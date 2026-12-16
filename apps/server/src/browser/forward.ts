import { isLoopbackHost } from "@zulv/shared/browser";
import { randomBytes } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import { connect as netConnect, type Socket } from "node:net";
import { connect as tlsConnect } from "node:tls";
import type { AddressInfo } from "node:net";
import { bridgeScript } from "./bridge.ts";

/**
 * 网页版内置浏览器的端口转发("preview tunnel"):浏览器在别的设备上,看不到服务端本机的 `localhost:5173`,
 * 所以服务端在自己的监听地址上为每个目标开一个空闲端口,把请求(连同 WebSocket,HMR 靠它)转给目标;
 * 页面用 `location.hostname:端口` 放进 iframe。
 *
 * - 目标只能是服务端本机的回环地址(否则就成了开放代理);同一个目标复用一个转发。
 * - 鉴权:`openPreview` 给一次性、短时效的票据,页面带 `?zulv_preview=票据` 打开 → 换成 HttpOnly cookie
 *   `zulv_pv_<端口>`(同主机不同端口算同站,iframe 里会带上)→ 302 去掉参数;没有 cookie 就 401。
 *   转发给目标之前去掉这个 cookie。
 * - 改写:请求的 Host、Origin、Referer 改成目标的(Vite 的 allowedHosts 检查要用);响应去掉 X-Frame-Options 和
 *   CSP 里的 frame-ancestors,指向目标的 Location 改成相对地址;HTML 里注入桥接脚本(bridge.ts,请求 HTML 时要求目标不压缩)。
 * - 30 分钟没有请求就关;删线程时关;最多 `MAX_FORWARDS` 个。
 * 已知限制:zulv 放在 TLS 反向代理后面时,转发端口不经过那层,https 页面里嵌 http 会被浏览器当成混合内容拦掉。
 */

export const PREVIEW_PARAM = "zulv_preview";
export const BRIDGE_PATH = "/__zulv_bridge.js";
const TICKET_TTL_MS = 60_000;
const IDLE_MS = 30 * 60_000;
const MAX_FORWARDS = 20;
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export class PreviewError extends Error {}

/** 能转发的目标:http(s) 的回环地址;`0.0.0.0` 换成 localhost。不行返回 null。 */
export function previewTarget(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !isLoopbackHost(url.hostname))
    return null;
  if (url.hostname === "0.0.0.0") url.hostname = "localhost";
  return url;
}

export const cookieName = (port: number) => `zulv_pv_${port}`;

export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    cookies.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
  }
  return cookies;
}

/** 去掉某个 cookie;一个不剩就返回 undefined(整个头都不发)。 */
export function withoutCookie(header: string | undefined, name: string): string | undefined {
  const rest = (header ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith(`${name}=`));
  return rest.length === 0 ? undefined : rest.join("; ");
}

/** 发给目标的请求头:去掉逐跳头和我们的 cookie,Host/Origin/Referer 改成目标的。 */
export function upstreamHeaders(
  headers: IncomingHttpHeaders,
  target: URL,
  previewOrigin: string,
  port: number,
  options: { readonly keepUpgrade?: boolean } = {},
): OutgoingHttpHeaders {
  const result: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (
      HOP_BY_HOP.has(name) &&
      !(options.keepUpgrade === true && (name === "upgrade" || name === "connection"))
    )
      continue;
    result[name] = value;
  }
  result["host"] = target.host;
  if (typeof headers.origin === "string") result["origin"] = target.origin;
  if (typeof headers.referer === "string" && headers.referer.startsWith(previewOrigin))
    result["referer"] = target.origin + headers.referer.slice(previewOrigin.length);
  const cookie = withoutCookie(headers.cookie, cookieName(port));
  if (cookie === undefined) delete result["cookie"];
  else result["cookie"] = cookie;
  // 要页面(HTML)时不要压缩:得往里面注入桥接脚本
  if (typeof headers.accept === "string" && headers.accept.includes("text/html"))
    result["accept-encoding"] = "identity";
  return result;
}

/** CSP 里去掉 frame-ancestors(预览要能放进 iframe)。 */
export function withoutFrameAncestors(policy: string): string {
  return policy
    .split(";")
    .map((directive) => directive.trim())
    .filter((directive) => directive !== "" && !/^frame-ancestors(\s|$)/i.test(directive))
    .join("; ");
}

/** 发回给浏览器的响应头:能放进 iframe、指向目标的跳转改成相对地址。 */
export function downstreamHeaders(headers: IncomingHttpHeaders, target: URL): OutgoingHttpHeaders {
  const result: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || HOP_BY_HOP.has(name) || name === "x-frame-options") continue;
    if (name === "content-security-policy" || name === "content-security-policy-report-only") {
      const policies = (Array.isArray(value) ? value : [value])
        .map(withoutFrameAncestors)
        .filter((policy) => policy !== "");
      if (policies.length > 0) result[name] = policies.join(", ");
      continue;
    }
    if (name === "location" && typeof value === "string") {
      try {
        const location = new URL(value, target);
        result[name] =
          location.origin === target.origin
            ? `${location.pathname}${location.search}${location.hash}`
            : value;
      } catch {
        result[name] = value;
      }
      continue;
    }
    result[name] = value;
  }
  return result;
}

/** HTML 里插入桥接脚本:放在 `<head>` 开头(没有就 `<html>` 后面,再没有就最前面)。 */
export function injectBridge(html: string): string {
  const tag = `<script src="${BRIDGE_PATH}"></script>`;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head !== null)
    return (
      html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length)
    );
  const root = /<html(\s[^>]*)?>/i.exec(html);
  if (root !== null)
    return (
      html.slice(0, root.index + root[0].length) + tag + html.slice(root.index + root[0].length)
    );
  return tag + html;
}

interface Forward {
  readonly key: string;
  readonly threadIds: Set<string>;
  readonly target: URL;
  readonly server: Server;
  readonly port: number;
  readonly secret: string;
  /** 能和桥接脚本说话的父页面来源(打开过这个预览的 zulv 页面)。 */
  readonly parents: Set<string>;
  readonly sockets: Set<Socket>;
  lastUsed: number;
}

export interface PreviewForwarderOptions {
  /** 监听地址(和 zulv 自己的一样);ws 服务器起来后用 `setHost` 设。 */
  readonly host?: string;
  /** 端口范围(`ZULV_PREVIEW_PORTS=40000-40100`);不设就让系统挑。 */
  readonly ports?: { readonly from: number; readonly to: number } | null;
  readonly idleMs?: number;
  readonly now?: () => number;
}

export function parsePortRange(raw: string | undefined): { from: number; to: number } | null {
  const match = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(raw ?? "");
  if (match === null) return null;
  const from = Number(match[1]);
  const to = Number(match[2]);
  return from > 0 && to <= 65535 && from <= to ? { from, to } : null;
}

export function createPreviewForwarder(options: PreviewForwarderOptions = {}) {
  let host = options.host ?? "127.0.0.1";
  const idleMs = options.idleMs ?? IDLE_MS;
  const now = options.now ?? Date.now;
  const forwards = new Map<string, Forward>();
  const tickets = new Map<string, { key: string; expires: number }>();

  const sweep = setInterval(() => {
    const at = now();
    for (const forward of forwards.values()) if (at - forward.lastUsed > idleMs) close(forward);
    for (const [ticket, entry] of tickets) if (entry.expires < at) tickets.delete(ticket);
  }, 60_000);
  sweep.unref();

  function close(forward: Forward): void {
    forwards.delete(forward.key);
    for (const socket of forward.sockets) socket.destroy();
    forward.server.close();
  }

  const send = (
    response: ServerResponse,
    status: number,
    body: string,
    headers: OutgoingHttpHeaders = {},
  ) => {
    response.writeHead(status, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    });
    response.end(body);
  };

  function previewOrigin(forward: Forward, request: IncomingMessage): string {
    return `http://${request.headers.host ?? `${host}:${forward.port}`}`;
  }

  function authorized(forward: Forward, request: IncomingMessage): boolean {
    return parseCookies(request.headers.cookie).get(cookieName(forward.port)) === forward.secret;
  }

  function handle(forward: Forward, request: IncomingMessage, response: ServerResponse): void {
    forward.lastUsed = now();
    const url = new URL(request.url ?? "/", "http://preview");
    if (url.pathname === BRIDGE_PATH) {
      response.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end(bridgeScript([...forward.parents]));
      return;
    }
    const ticket = url.searchParams.get(PREVIEW_PARAM);
    if (ticket !== null) {
      const entry = tickets.get(ticket);
      tickets.delete(ticket);
      if (entry === undefined || entry.key !== forward.key || entry.expires < now())
        return send(response, 401, "This preview link has expired. Open it again from zulv.");
      url.searchParams.delete(PREVIEW_PARAM);
      return send(response, 302, "", {
        location: `${url.pathname}${url.search}${url.hash}`,
        "set-cookie": `${cookieName(forward.port)}=${forward.secret}; Path=/; HttpOnly; SameSite=Lax`,
      });
    }
    if (!authorized(forward, request))
      return send(response, 401, "Open this preview from zulv's built-in browser.");

    const target = forward.target;
    const upstream = (target.protocol === "https:" ? httpsRequest : httpRequest)(
      {
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ""),
        port: target.port === "" ? undefined : Number(target.port),
        method: request.method,
        path: request.url,
        headers: upstreamHeaders(
          request.headers,
          target,
          previewOrigin(forward, request),
          forward.port,
        ),
        // 本机的 https 开发服务器多半是自签证书
        rejectUnauthorized: false,
      },
      (reply) => {
        const headers = downstreamHeaders(reply.headers, target);
        const type = String(reply.headers["content-type"] ?? "");
        const encoding = String(reply.headers["content-encoding"] ?? "identity");
        if (!type.includes("text/html") || encoding !== "identity" || request.method === "HEAD") {
          response.writeHead(reply.statusCode ?? 502, headers);
          reply.pipe(response);
          return;
        }
        const chunks: Buffer[] = [];
        reply.on("data", (chunk: Buffer) => chunks.push(chunk));
        reply.on("end", () => {
          const body = Buffer.from(injectBridge(Buffer.concat(chunks).toString("utf8")), "utf8");
          delete headers["content-length"];
          headers["content-length"] = body.length;
          response.writeHead(reply.statusCode ?? 502, headers);
          response.end(body);
        });
        reply.on("error", () => response.destroy());
      },
    );
    upstream.on("error", (error) =>
      response.headersSent
        ? response.destroy()
        : send(response, 502, `Could not reach ${target.origin}: ${error.message}`),
    );
    request.pipe(upstream);
  }

  /** WebSocket(Vite 的 HMR 之类):检查 cookie,改写 Host/Origin,接上目标后两头对接。 */
  function upgrade(forward: Forward, request: IncomingMessage, socket: Socket, head: Buffer): void {
    forward.lastUsed = now();
    if (!authorized(forward, request)) {
      socket.end("HTTP/1.1 401 Unauthorized\r\n\r\n");
      return;
    }
    const target = forward.target;
    const port =
      target.port === "" ? (target.protocol === "https:" ? 443 : 80) : Number(target.port);
    const hostname = target.hostname.replace(/^\[|\]$/g, "");
    const upstream =
      target.protocol === "https:"
        ? tlsConnect({ host: hostname, port, rejectUnauthorized: false })
        : netConnect({ host: hostname, port });
    forward.sockets.add(socket);
    forward.sockets.add(upstream);
    const cleanup = () => {
      forward.sockets.delete(socket);
      forward.sockets.delete(upstream);
      socket.destroy();
      upstream.destroy();
    };
    upstream.on("error", cleanup);
    socket.on("error", cleanup);
    upstream.on("close", cleanup);
    socket.on("close", cleanup);
    upstream.on(target.protocol === "https:" ? "secureConnect" : "connect", () => {
      const headers = upstreamHeaders(
        request.headers,
        target,
        previewOrigin(forward, request),
        forward.port,
        {
          keepUpgrade: true,
        },
      );
      const lines = [`${request.method ?? "GET"} ${request.url ?? "/"} HTTP/1.1`];
      for (const [name, value] of Object.entries(headers)) {
        if (value === undefined) continue;
        for (const item of Array.isArray(value) ? value : [value])
          lines.push(`${name}: ${String(item)}`);
      }
      upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
      if (head.length > 0) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
  }

  async function listen(server: Server): Promise<number> {
    const range = options.ports ?? null;
    const tryPort = (port: number) =>
      new Promise<number>((resolve, reject) => {
        const onError = (error: Error) => {
          server.off("listening", onListening);
          reject(error);
        };
        const onListening = () => {
          server.off("error", onError);
          resolve((server.address() as AddressInfo).port);
        };
        server.once("error", onError);
        server.once("listening", onListening);
        server.listen(port, host);
      });
    if (range === null) return tryPort(0);
    const used = new Set([...forwards.values()].map((forward) => forward.port));
    for (let port = range.from; port <= range.to; port += 1) {
      if (used.has(port)) continue;
      try {
        return await tryPort(port);
      } catch {
        // 被占了:试下一个
      }
    }
    throw new PreviewError(`No free preview port in ${range.from}-${range.to}.`);
  }

  return {
    setHost(next: string): void {
      host = next;
    },

    /**
     * 为这个目标开(或复用)一个转发,发一张一次性票据。`parentOrigin` 是打开预览的 zulv 页面的来源(桥接脚本只和它说话)。
     * 返回转发端口、票据,以及目标地址里的路径(页面拼成 `http://<自己的主机名>:<端口><路径>?zulv_preview=<票据>`)。
     */
    async open(input: {
      readonly threadId: string;
      readonly url: string;
      readonly parentOrigin: string | null;
    }): Promise<{ port: number; ticket: string; path: string; target: string }> {
      const target = previewTarget(input.url);
      if (target === null)
        throw new PreviewError(
          "Only addresses on the zulv server itself (localhost, 127.0.0.1) can be previewed.",
        );
      const key = target.origin;
      let forward = forwards.get(key);
      if (forward === undefined) {
        if (forwards.size >= MAX_FORWARDS) {
          const oldest = [...forwards.values()].sort((a, b) => a.lastUsed - b.lastUsed)[0]!;
          close(oldest);
        }
        const server = createServer();
        const port = await listen(server);
        const created: Forward = {
          key,
          threadIds: new Set(),
          target: new URL(target.origin),
          server,
          port,
          secret: randomBytes(24).toString("hex"),
          parents: new Set(),
          sockets: new Set(),
          lastUsed: now(),
        };
        server.on("request", (request, response) => handle(created, request, response));
        server.on("upgrade", (request, socket, head) =>
          upgrade(created, request, socket as Socket, head),
        );
        server.on("connection", (socket) => {
          created.sockets.add(socket);
          socket.on("close", () => created.sockets.delete(socket));
        });
        forwards.set(key, created);
        forward = created;
      }
      forward.threadIds.add(input.threadId);
      if (input.parentOrigin !== null) forward.parents.add(input.parentOrigin);
      forward.lastUsed = now();
      const ticket = randomBytes(24).toString("hex");
      tickets.set(ticket, { key, expires: now() + TICKET_TTL_MS });
      return {
        port: forward.port,
        ticket,
        path: `${target.pathname}${target.search}${target.hash}`,
        target: target.origin,
      };
    },

    /** 删线程:只被它用着的转发关掉。 */
    closeThread(threadId: string): void {
      for (const forward of forwards.values()) {
        forward.threadIds.delete(threadId);
        if (forward.threadIds.size === 0) close(forward);
      }
    },

    closeAll(): void {
      clearInterval(sweep);
      for (const forward of forwards.values()) close(forward);
      tickets.clear();
    },

    count: (): number => forwards.size,
  };
}

export type PreviewForwarder = ReturnType<typeof createPreviewForwarder>;
