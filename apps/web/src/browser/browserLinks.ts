import { previewable } from "@zulv/shared/browser";
import { createContext, useContext, useRef } from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { browserPrefsController } from "./browserPrefs.ts";
import { browserMode } from "./driver.ts";
import { linkTarget, webHost } from "./linkRouting.ts";

/**
 * 对话和终端里的链接能在内置浏览器打开的地方(照 `FileLinkContext`):ThreadView 在桌面版提供
 * "在当前线程新开一个浏览器标签页";没有(网页版、设置里的预览)就照旧交给系统浏览器。
 */
export const BrowserLinkContext = createContext<{
  readonly open: (url: string) => void;
} | null>(null);

type ModifierEvent = Pick<MouseEvent, "metaKey" | "ctrlKey">;

/**
 * 按偏好和这次点击的修饰键决定链接去哪儿:要在内置浏览器打开的就打开并返回 true(调用方别再走默认处理),
 * 否则返回 false。返回的函数身份不变(终端只在创建时绑定一次处理函数)。
 */
export function useBrowserLinkOpener(): (url: string, event?: ModifierEvent) => boolean {
  const context = useContext(BrowserLinkContext);
  const latest = useRef(context);
  latest.current = context;
  const opener = useRef((url: string, event?: ModifierEvent) => {
    const current = latest.current;
    if (current === null) return false;
    const invert = event !== undefined && (isMacPlatform() ? event.metaKey : event.ctrlKey);
    if (linkTarget(url, browserPrefsController.store.getState().links, invert) !== "internal")
      return false;
    current.open(url);
    return true;
  });
  return opener.current;
}

/**
 * "在内置浏览器打开"按钮用,不看链接偏好。这里打不开这个地址时返回 null:没有内置浏览器,
 * 或者是网页版(只能预览服务端本机的地址)。
 */
export function useOpenInBuiltInBrowser(url: string): (() => void) | null {
  const context = useContext(BrowserLinkContext);
  if (context === null || webHost(url) === null) return null;
  if (browserMode() !== "webview" && !previewable(url)) return null;
  return () => context.open(url);
}
