/**
 * 内置浏览器(右侧面板的 browser 标签页)在桌面壳和网页之间共用的约定。
 * 桌面版没有 preload,主进程只能用 `executeJavaScript` 在页面里派发 CustomEvent 把消息交给网页。
 */

/** 所有内置浏览器标签页共用的持久分区:和 zulv 自己的页面(默认分区)隔离,登录态跨线程共享。 */
export const BROWSER_PARTITION = "persist:zulv-browser";

/** 网页里的 `window.open` / `target=_blank`:主进程拒绝开新窗口,派发这个事件让页面在新标签页里打开。 */
export const BROWSER_OPEN_EVENT = "zulv:browser-open";

/** 焦点在网页里时按下的浏览器快捷键(⌘L、⌘R、⌘[、⌘]):主进程拦下来,派发这个事件交给对应的标签页。 */
export const BROWSER_COMMAND_EVENT = "zulv:browser-command";

export type BrowserCommand = "focus-address" | "reload" | "back" | "forward";

export interface BrowserOpenDetail {
  readonly webContentsId: number;
  readonly url: string;
}

export interface BrowserCommandDetail {
  readonly webContentsId: number;
  readonly command: BrowserCommand;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/** 主机名是不是本机或局域网:localhost、`*.localhost`、`*.local`、回环、0.0.0.0、10/8、172.16/12、192.168/16、169.254/16。 */
export function isLocalHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  if (
    host === "::1" ||
    host === "::" ||
    host.startsWith("fe80:") ||
    /^f[cd][0-9a-f]{2}:/.test(host)
  )
    return true;
  const ipv4 = IPV4.exec(host);
  if (ipv4 === null) return false;
  const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
  return (
    a === 127 ||
    a === 10 ||
    (a === 0 && host === "0.0.0.0") ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

/** agent 能用浏览器打开哪些地址:off 不能用;local 只能本机和局域网;any 不限(都只限 http(s))。 */
export type BrowserAgentPolicy = "off" | "local" | "any";

/** 这个地址 agent 能不能打开(服务端和浏览器宿主各查一遍)。 */
export function agentUrlAllowed(url: string, policy: BrowserAgentPolicy): boolean {
  if (policy === "off") return false;
  if (url === "about:blank") return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return policy === "any" || isLocalHost(parsed.hostname);
  } catch {
    return false;
  }
}

/** 主机名是不是本机回环(localhost、`*.localhost`、127.x、::1、0.0.0.0)。网页版的预览只能转发到这些地址。 */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "::1" ||
    host === "0.0.0.0" ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)
  );
}

/** 网页版能预览的地址:http(s) 且是服务端本机的回环地址。 */
export function previewable(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      isLoopbackHost(parsed.hostname)
    );
  } catch {
    return false;
  }
}
