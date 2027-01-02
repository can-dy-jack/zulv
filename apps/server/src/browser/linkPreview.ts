/**
 * 对话里外链的摘要卡片:服务端抓网页头部,取标题、描述和封面图地址。地址来自 agent 的回复,悬停就会抓,所以
 * 不带任何凭据、不执行脚本、只连公网地址(每一跳重定向都重新检查),并限制大小和时长。任何失败都返回 null。
 */

import type { LinkPreview } from "@zulv/contracts";
import { isLocalHost } from "@zulv/shared/browser";
import { lookup as dnsLookup } from "node:dns";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import type { Readable } from "node:stream";
import { createBrotliDecompress, createGunzip, createInflate } from "node:zlib";

const TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 5;
const MAX_BYTES = 1024 * 1024;
const MAX_URL_LENGTH = 4096;
const MAX_TAG_LENGTH = 4000;

const special4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  special4.addSubnet(network, prefix, "ipv4");

/** Clash 之类的 fake-ip 模式把域名解析到这一段,再由代理连真实地址。 */
const fakeIp = new BlockList();
fakeIp.addSubnet("198.18.0.0", 15, "ipv4");

const global6 = new BlockList();
global6.addSubnet("2000::", 3, "ipv6");
const special6 = new BlockList();
special6.addSubnet("2001::", 32, "ipv6");
special6.addSubnet("2001:db8::", 32, "ipv6");
special6.addSubnet("2002::", 16, "ipv6");

/**
 * 能不能连这个 IP。`resolved` 是域名解析出来的(不是地址里直接写的):这时放行 fake-ip 网段,
 * 否则开着这类代理的机器上一个预览也抓不到。
 */
export function previewAddressAllowed(address: string, resolved: boolean): boolean {
  const family = isIP(address);
  if (family === 4)
    return !special4.check(address, "ipv4") || (resolved && fakeIp.check(address, "ipv4"));
  if (family === 6) return global6.check(address, "ipv6") && !special6.check(address, "ipv6");
  return false;
}

export interface PreviewOptions {
  /** 测试用:放行本机的假网站。 */
  readonly allowAddress?: (address: string, resolved: boolean) => boolean;
  readonly timeoutMs?: number;
}

export async function fetchLinkPreview(
  url: string,
  { allowAddress = previewAddressAllowed, timeoutMs = TIMEOUT_MS }: PreviewOptions = {},
): Promise<LinkPreview | null> {
  if (url.length > MAX_URL_LENGTH) return null;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    let target = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await get(target, allowAddress, signal);
      try {
        const status = response.statusCode ?? 0;
        const { location } = response.headers;
        if (status >= 300 && status < 400 && location !== undefined) {
          target = new URL(location, target);
          continue;
        }
        const type = response.headers["content-type"] ?? "";
        if (status !== 200 || !/^\s*(text\/html|application\/xhtml\+xml)\b/i.test(type))
          return null;
        return parseLinkPreview(decodeHtml(await readHead(response, signal), type), target);
      } finally {
        response.destroy();
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** 发一个 GET。连接用的就是检查过的那个解析结果,域名中途改指向内网也连不过去。 */
function get(
  url: URL,
  allowAddress: (address: string, resolved: boolean) => boolean,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("unsupported");
  if (url.username !== "" || url.password !== "") throw new Error("credentials");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  // 地址里直接写 IP 时不会走 lookup,要在这里检查
  if (isIP(host) !== 0 && !allowAddress(host, false)) throw new Error("blocked");
  const lookup: LookupFunction = (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error !== null) return callback(error, "");
      const allowed = addresses.filter(({ address }) => allowAddress(address, true));
      const first = allowed[0];
      if (first === undefined) return callback(new Error("blocked"), "");
      if (options.all === true) callback(null, allowed);
      else callback(null, first.address, first.family);
    });
  };
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const request = send(
      url,
      {
        // 不复用全局 agent:不和别处的连接混用
        agent: false,
        lookup,
        signal,
        headers: {
          accept: "text/html,application/xhtml+xml",
          "accept-encoding": "gzip, deflate, br",
          "user-agent": "Mozilla/5.0 (compatible; zulv-link-preview)",
        },
      },
      resolve,
    );
    request.on("error", reject);
    request.end();
  });
}

/** 读到 `</head>` 或大小上限为止(要的信息都在头部)。 */
async function readHead(response: IncomingMessage, signal: AbortSignal): Promise<Buffer> {
  const encoding = response.headers["content-encoding"]?.trim().toLowerCase();
  const decoder =
    encoding === "gzip"
      ? createGunzip()
      : encoding === "deflate"
        ? createInflate()
        : encoding === "br"
          ? createBrotliDecompress()
          : null;
  const body: Readable = decoder === null ? response : response.pipe(decoder);
  if (decoder !== null) response.on("error", (error) => decoder.destroy(error));
  const chunks: Buffer[] = [];
  let size = 0;
  let tail = "";
  try {
    for await (const chunk of body as AsyncIterable<Buffer>) {
      signal.throwIfAborted();
      chunks.push(chunk);
      size += chunk.length;
      const seen = tail + chunk.toString("latin1").toLowerCase();
      if (size >= MAX_BYTES || seen.includes("</head>")) break;
      tail = seen.slice(-6);
    }
  } finally {
    decoder?.destroy();
  }
  return Buffer.concat(chunks).subarray(0, MAX_BYTES);
}

function decodeHtml(bytes: Buffer, contentType: string): string {
  const label =
    /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] ??
    /<meta[^<>]{0,200}?charset\s*=\s*["']?([\w-]+)/i.exec(
      bytes.subarray(0, 4096).toString("latin1"),
    )?.[1];
  try {
    return new TextDecoder(label ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  middot: "·",
};

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (match, name: string) => {
    if (name.startsWith("#")) {
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return ENTITIES[name.toLowerCase()] ?? match;
  });

/** `<meta>` 的 property / name → content,同名的取第一个。页面内容不可信,每个标签只看有限的长度,免得正则卡住。 */
function metaTags(html: string): ReadonlyMap<string, string> {
  const tags = new Map<string, string>();
  for (const segment of html.split(/<meta(?=[\s/])/i).slice(1)) {
    const body = /^((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(segment.slice(0, MAX_TAG_LENGTH))?.[1];
    if (body === undefined) continue;
    const attributes = new Map<string, string>();
    for (const match of body.matchAll(
      /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g,
    ))
      attributes.set(match[1]!.toLowerCase(), match[2] ?? match[3] ?? match[4] ?? "");
    const key = (attributes.get("property") ?? attributes.get("name"))?.toLowerCase();
    const content = attributes.get("content");
    if (key !== undefined && content !== undefined && content !== "" && !tags.has(key))
      tags.set(key, content);
  }
  return tags;
}

function text(value: string | undefined, limit: number): string | undefined {
  if (value === undefined) return undefined;
  const clean = decodeEntities(value).replace(/\s+/g, " ").trim();
  if (clean === "") return undefined;
  const characters = Array.from(clean);
  return characters.length > limit ? `${characters.slice(0, limit).join("")}…` : clean;
}

/** 封面图由客户端直接加载,所以只给公网的 https 地址。 */
function imageUrl(value: string | undefined, base: URL): string | undefined {
  if (value === undefined) return undefined;
  try {
    const url = new URL(decodeEntities(value).trim(), base);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return undefined;
    if (isLocalHost(host) || (isIP(host) !== 0 && !previewAddressAllowed(host, false)))
      return undefined;
    return url.href.length > MAX_URL_LENGTH ? undefined : url.href;
  } catch {
    return undefined;
  }
}

export function parseLinkPreview(html: string, base: URL): LinkPreview | null {
  // 注释和脚本里的标签不算;没闭合的一直删到结尾
  const source = html.replace(
    /<!--[\s\S]*?(?:-->|$)|<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi,
    " ",
  );
  const meta = metaTags(source);
  const pick = (...keys: string[]) => keys.map((key) => meta.get(key)).find(Boolean);
  const title = text(
    pick("og:title", "twitter:title") ?? /<title\b[^<>]{0,500}>([^<]{0,2000})/i.exec(source)?.[1],
    200,
  );
  const description = text(pick("og:description", "twitter:description", "description"), 400);
  const siteName = text(pick("og:site_name"), 80);
  const image = imageUrl(pick("og:image:secure_url", "og:image", "twitter:image"), base);
  if (title === undefined && description === undefined && image === undefined) return null;
  return {
    ...(title === undefined ? {} : { title }),
    ...(description === undefined ? {} : { description }),
    ...(siteName === undefined ? {} : { siteName }),
    ...(image === undefined ? {} : { image }),
  };
}
