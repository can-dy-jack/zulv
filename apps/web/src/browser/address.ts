import { isLocalHost } from "./linkRouting.ts";

/** 地址栏里输的不像地址时用来搜索。 */
export const DEFAULT_SEARCH_URL = "https://www.bing.com/search?q=";

const SCHEME = /^([a-z][a-z\d+.-]*):/i;
/** `host`、`host:port`、`[::1]:port`,后面可以跟路径、查询、锚点。 */
const HOST_LIKE = /^(\[[0-9a-f:.]+\]|[^\s/?#:]+)(:\d{1,5})?([/?#].*)?$/i;

/**
 * 地址栏的输入 → 要打开的地址:
 * 带 http(s):// 的原样用;`localhost:3000`、局域网地址补 `http://`;带点或端口的(像域名)补 `https://`;
 * 其他(有空格、单个词、别的协议)按搜索处理。空输入返回 null。纯函数,方便测试。
 */
export function normalizeAddress(input: string, searchUrl = DEFAULT_SEARCH_URL): string | null {
  const text = input.trim();
  if (text === "") return null;
  if (text === "about:blank") return text;
  const scheme = SCHEME.exec(text)?.[1]?.toLowerCase();
  if (scheme === "http" || scheme === "https") {
    try {
      return new URL(text).toString();
    } catch {
      return search(text, searchUrl);
    }
  }
  const hostLike = /\s/.test(text) ? null : HOST_LIKE.exec(text);
  // `localhost:3000` 会被当成协议 "localhost:";只有真正像 `scheme:` 而又不是 host:port 的才算别的协议
  if (hostLike !== null) {
    const host = hostLike[1]!;
    const port = hostLike[2];
    const hostname = host.replace(/^\[|\]$/g, "");
    if (isLocalHost(hostname)) return tryUrl(`http://${text}`) ?? search(text, searchUrl);
    if (port !== undefined || (host.includes(".") && !host.startsWith(".") && !host.endsWith(".")))
      return tryUrl(`https://${text}`) ?? search(text, searchUrl);
  }
  return search(text, searchUrl);
}

function tryUrl(text: string): string | null {
  try {
    return new URL(text).toString();
  } catch {
    return null;
  }
}

const search = (text: string, searchUrl: string) => `${searchUrl}${encodeURIComponent(text)}`;

/** 地址栏里显示的地址:去掉末尾多余的 `/`,`about:blank` 显示成空。 */
export function displayAddress(url: string): string {
  if (url === "about:blank") return "";
  try {
    const parsed = new URL(url);
    return parsed.pathname === "/" && parsed.search === "" && parsed.hash === ""
      ? `${parsed.protocol}//${parsed.host}`
      : url;
  } catch {
    return url;
  }
}
