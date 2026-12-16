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
