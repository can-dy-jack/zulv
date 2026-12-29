import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename } from "node:path";
import { pipeline } from "node:stream";

/**
 * 右侧面板里放视频:`<video>` 要按 Range 分段取,走不了 WebSocket。能不能读由 `readWorkspaceFile` 判断,
 * 这里只把认可过的那一个文件挂到带随机 token 的地址上。token 只存内存,30 分钟没人取就失效。
 */

export const MEDIA_PREVIEW_PREFIX = "/media-preview/";
const IDLE_MS = 30 * 60_000;
const MAX_PREVIEWS = 50;

/** `ftyp` 容器里不是视频的那些:AVIF / HEIC 图片、纯音频;`qt  `(MOV)能不能放看编码,不认。 */
const NOT_MP4 = new Set(["avif", "avis", "heic", "heix", "mif1", "msf1", "M4A ", "M4B ", "qt  "]);

/** 按文件头判断是不是能在页面里播放的视频(MP4、WebM);不看扩展名。 */
export function sniffVideoType(head: Buffer): string | null {
  if (head.toString("latin1", 4, 8) === "ftyp")
    return NOT_MP4.has(head.toString("latin1", 8, 12)) ? null : "video/mp4";
  // EBML 头里的 DocType 区分 WebM 和 Matroska
  if (head.length < 4 || head.readUInt32BE(0) !== 0x1a45dfa3) return null;
  return head.subarray(0, 64).includes("webm") ? "video/webm" : null;
}

/** 单段的 `bytes=a-b` / `a-` / `-n`;认不出(含多段)返回 null 按整个文件给,超出范围是 "unsatisfiable"。 */
export function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header ?? "");
  if (match === null) return null;
  const [, from = "", to = ""] = match;
  if (from === "" && to === "") return null;
  const start = from === "" ? Math.max(0, size - Number(to)) : Number(from);
  const end = from === "" || to === "" ? size - 1 : Math.min(Number(to), size - 1);
  if (start >= size || start > end) return "unsatisfiable";
  return { start, end };
}

interface Preview {
  readonly real: string;
  readonly type: string;
  lastUsed: number;
}

export function createMediaPreviews(options: { readonly now?: () => number } = {}) {
  const now = options.now ?? Date.now;
  const previews = new Map<string, Preview>();

  function expire(): void {
    for (const [token, preview] of previews)
      if (now() - preview.lastUsed > IDLE_MS) previews.delete(token);
  }

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const notFound = () => {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      response.end("Not Found\n");
    };
    if (request.method !== "GET" && request.method !== "HEAD") return notFound();
    // 地址里的文件名只是给人看的,读哪个文件只由 token 决定
    const [token = ""] = (request.url ?? "").slice(MEDIA_PREVIEW_PREFIX.length).split("/");
    expire();
    const preview = previews.get(token);
    if (preview === undefined) return notFound();
    let size: number;
    try {
      // 登记之后被换成指向别处的符号链接就不给
      if ((await realpath(preview.real)) !== preview.real) return notFound();
      const info = await stat(preview.real);
      if (!info.isFile()) return notFound();
      size = info.size;
    } catch {
      return notFound();
    }
    preview.lastUsed = now();
    const headers = {
      "Content-Type": preview.type,
      "Accept-Ranges": "bytes",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    };
    const range = parseRange(request.headers.range, size);
    if (range === "unsatisfiable") {
      response.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` });
      response.end();
      return;
    }
    response.writeHead(range === null ? 200 : 206, {
      ...headers,
      "Content-Length": range === null ? size : range.end - range.start + 1,
      ...(range === null ? {} : { "Content-Range": `bytes ${range.start}-${range.end}/${size}` }),
    });
    if (request.method === "HEAD" || size === 0) {
      response.end();
      return;
    }
    // 播放器拖进度条时会中途断开:pipeline 会关掉读流,`pipe` 不会
    pipeline(createReadStream(preview.real, range ?? {}), response, () => {});
  }

  return {
    /** `real` 是解开符号链接后的绝对路径,调用方已经判断过能读;同一个文件复用一个 token。 */
    register(real: string, type: string): string {
      expire();
      let token = [...previews].find(([, p]) => p.real === real && p.type === type)?.[0];
      if (token === undefined) {
        if (previews.size >= MAX_PREVIEWS) {
          const [oldest] = [...previews].sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0]!;
          previews.delete(oldest);
        }
        token = randomBytes(32).toString("hex");
      }
      previews.set(token, { real, type, lastUsed: now() });
      return `${MEDIA_PREVIEW_PREFIX}${token}/${encodeURIComponent(basename(real))}`;
    },

    /** 是视频的请求就接手,返回 true。 */
    serve(request: IncomingMessage, response: ServerResponse): boolean {
      if (!(request.url ?? "").startsWith(MEDIA_PREVIEW_PREFIX)) return false;
      handle(request, response).catch((error: unknown) => {
        console.error("media preview request failed", error);
        if (!response.headersSent) response.writeHead(500);
        response.end();
      });
      return true;
    },
  };
}
