/**
 * 链接在哪儿打开:回环和私网地址(本机起的开发服务)在内置浏览器里打开,公网地址交给系统浏览器;
 * 按住 ⌘(其他平台 Ctrl)点击反过来。纯函数,方便测试。
 */

import { isLocalHost } from "@zulv/shared/browser";

export { isLocalHost };

export type LinkPreference = "auto" | "internal" | "external";

/** http(s) 地址的主机名;不是 http(s) 返回 null。 */
export function webHost(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.hostname : null;
  } catch {
    return null;
  }
}

/**
 * 这个链接该在哪儿打开;不是 http(s) 返回 null(交给原来的处理)。
 * `invert`:按着 ⌘/Ctrl 点的,反过来。
 */
export function linkTarget(
  url: string,
  preference: LinkPreference,
  invert: boolean,
): "internal" | "external" | null {
  const host = webHost(url);
  if (host === null) return null;
  const internal =
    preference === "internal" ? true : preference === "external" ? false : isLocalHost(host);
  return internal !== invert ? "internal" : "external";
}
