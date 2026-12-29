import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { RpcError } from "../errors.ts";

/**
 * 工作目录里的 HTML 文件预览:页面脚本要能跑,但不能碰 zulv。响应头的 CSP `sandbox` 让它成为独立的
 * 不透明来源(链接直接在浏览器里打开也一样,读不到 zulv 存在 localStorage 的配对信息),默认不许联网。
 * 地址里的随机 token 就是访问凭证:只存内存,只能读 HTML 所在目录及以下、白名单扩展名、非点开头的文件。
 */

export const HTML_PREVIEW_PREFIX = "/html-preview/";
export const MAX_HTML_PREVIEW_FILE_BYTES = 10 * 1024 * 1024;
const IDLE_MS = 30 * 60_000;
const MAX_PREVIEWS = 50;

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/**
 * ES module 和字体按 CORS 取,不透明来源的页面没有这个头就加载不了。只给脚本和字体:页面跳到外站后
 * 对方拿得到带 token 的地址,JSON 之类的不能让它跨源读走。
 */
const CORS = new Set([".js", ".mjs", ".woff", ".woff2", ".ttf", ".otf"]);

export function previewCsp(network: boolean): string {
  const remote = network ? " https:" : "";
  return [
    "sandbox allow-scripts allow-forms",
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' 'unsafe-eval'${remote}`,
    `style-src 'self' 'unsafe-inline'${remote}`,
    `img-src 'self' data: blob:${remote}`,
    `font-src 'self' data:${remote}`,
    `media-src 'self' data: blob:${remote}`,
    `connect-src ${network ? "https:" : "'none'"}`,
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'self'",
  ].join("; ");
}

/** HTML 里看得出来要加载外部资源(禁网时界面据此给"允许联网");`<a href>` 不算。 */
export function referencesExternal(html: string): boolean {
  return [
    /<(?:script|link|img|source|video|audio)\b[^>]*?\s(?:src|href|poster|srcset)\s*=\s*["']?\s*(?:https?:)?\/\//i,
    /url\(\s*["']?(?:https?:)?\/\//i,
    /@import\s+["'](?:https?:)?\/\//i,
    /\b(?:from|import)\s*\(?\s*["']https?:\/\//i,
  ].some((pattern) => pattern.test(html));
}

interface Preview {
  readonly root: string;
  readonly network: boolean;
  lastUsed: number;
}

export function createHtmlPreviews(options: { readonly now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const previews = new Map<string, Preview>();

  function expire(): void {
    for (const [token, preview] of previews)
      if (now() - preview.lastUsed > IDLE_MS) previews.delete(token);
  }

  /** 同一个目录、同样的联网选择复用一个 token。 */
  function tokenFor(root: string, network: boolean): string {
    expire();
    for (const [token, preview] of previews)
      if (preview.root === root && preview.network === network) {
        preview.lastUsed = now();
        return token;
      }
    if (previews.size >= MAX_PREVIEWS) {
      const [oldest] = [...previews].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]!;
      previews.delete(oldest);
    }
    const token = randomBytes(32).toString("hex");
    previews.set(token, { root, network, lastUsed: now() });
    return token;
  }

  /** `segments` 解开符号链接后仍在 `root` 里、不经过点开头的名字、扩展名认得、不太大的文件。 */
  async function locate(root: string, segments: ReadonlyArray<string>) {
    let real: string;
    try {
      real = await realpath(join(root, ...segments));
    } catch {
      return null;
    }
    const inside = relative(root, real).split(sep);
    if (!real.startsWith(join(root, sep)) || inside.some((part) => part.startsWith(".")))
      return null;
    const extension = extname(real).toLowerCase();
    const type = MIME[extension];
    if (type === undefined) return null;
    const info = await stat(real);
    if (!info.isFile() || info.size > MAX_HTML_PREVIEW_FILE_BYTES) return null;
    return { real, size: info.size, type, extension };
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const notFound = () => {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not Found\n");
    };
    if (request.method !== "GET" && request.method !== "HEAD") return notFound();
    // 不用 `new URL`:它会先把 `..` 折叠掉,这里要原样检查
    const [token = "", ...rest] = (request.url ?? "")
      .split("?")[0]!
      .slice(HTML_PREVIEW_PREFIX.length)
      .split("/");
    expire();
    const preview = previews.get(token);
    if (preview === undefined) return notFound();
    let segments: string[];
    try {
      segments = rest.map(decodeURIComponent);
    } catch {
      return notFound();
    }
    if (
      segments.length === 0 ||
      segments.some((part) => part === "" || part.startsWith(".") || /[/\\\0]/.test(part))
    )
      return notFound();
    const file = await locate(preview.root, segments);
    if (file === null) return notFound();
    preview.lastUsed = now();
    response.writeHead(200, {
      "Content-Type": file.type,
      "Content-Length": file.size,
      "Content-Security-Policy": previewCsp(preview.network),
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
      ...(CORS.has(file.extension) ? { "Access-Control-Allow-Origin": "*" } : {}),
    });
    if (request.method === "HEAD") response.end();
    else
      createReadStream(file.real)
        .on("error", () => response.destroy())
        .pipe(response);
  }

  return {
    /** `path` 相对 `base`(也可以是里面的绝对路径),规则和 `readWorkspaceFile` 一致。 */
    async open(
      base: string,
      path: string,
      network: boolean,
    ): Promise<{ url: string; external: boolean }> {
      const root = await realpath(base);
      const requested = path.replaceAll("\\", "/");
      let real: string;
      try {
        real = await realpath(isAbsolute(requested) ? requested : resolve(root, requested));
      } catch {
        throw new RpcError("not_found", "File not found.");
      }
      if (!real.startsWith(join(root, sep)))
        throw new RpcError("invalid", "The file is outside the workspace.");
      const directory = dirname(real);
      const name = real.slice(join(directory, sep).length);
      const file = /\.html?$/i.test(name) ? await locate(directory, [name]) : null;
      if (file === null) throw new RpcError("invalid", "This file can't be previewed.");
      const external = referencesExternal(await readFile(file.real, "utf8"));
      const token = tokenFor(directory, network);
      return { url: `${HTML_PREVIEW_PREFIX}${token}/${encodeURIComponent(name)}`, external };
    },

    /** 是预览的请求就接手,返回 true。 */
    serve(request: IncomingMessage, response: ServerResponse): boolean {
      if (!(request.url ?? "").startsWith(HTML_PREVIEW_PREFIX)) return false;
      handle(request, response).catch((error: unknown) => {
        console.error("html preview request failed", error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      return true;
    },
  };
}
