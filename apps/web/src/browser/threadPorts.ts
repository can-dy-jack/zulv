import type { ThreadPort } from "@zulv/contracts";

/**
 * 线程里检测到的服务(服务端 `subscribePorts` 推来的)在界面上的处理。纯函数,方便测试。
 */

/** 和上一份比新出现的端口;还没有上一份(刚订阅,第一份是基线)时一个都不算新。 */
export function freshPorts(
  known: ReadonlySet<number> | null,
  ports: ReadonlyArray<ThreadPort>,
): ThreadPort[] {
  if (known === null) return [];
  return ports.filter((port) => !known.has(port.port));
}

/** 地址里的端口(没写按协议默认);认不出返回 null。 */
function portOf(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.port === "" ? (parsed.protocol === "https:" ? 443 : 80) : Number(parsed.port);
  } catch {
    return null;
  }
}

/** 已经有浏览器标签页开着这个本机端口了(那就不用再提示、自动打开)。 */
export function portOpenIn(port: ThreadPort, urls: ReadonlyArray<string>): boolean {
  return urls.some((url) => {
    if (portOf(url) !== port.port) return false;
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === port.host;
  });
}

/** 显示用的短地址:`localhost:5173`(带路径的加上路径)。 */
export function portLabel(port: ThreadPort): string {
  try {
    const url = new URL(port.url);
    const path = url.pathname === "/" ? "" : url.pathname;
    return `${url.host}${path}`;
  } catch {
    return `localhost:${port.port}`;
  }
}
