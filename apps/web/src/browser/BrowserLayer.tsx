import { useEffect } from "react";
import { createPortal } from "react-dom";
import {
  BROWSER_COMMAND_EVENT,
  BROWSER_OPEN_EVENT,
  type BrowserCommandDetail,
  type BrowserOpenDetail,
} from "@zulv/shared/browser";
import { useScopes } from "../state/hooks.ts";
import { browserStore } from "./browserStore.ts";
import { webviewSupported } from "./driver.ts";
import { startBrowserHost } from "./hostClient.ts";
import styles from "./BrowserLayer.module.css";

const BROWSER_COMMANDS = new Set(["focus-address", "reload", "back", "forward"]);

/**
 * 内置浏览器的固定层(挂在 App 根上,只在桌面版渲染):持有全部 webview(见 browserStore.ts),
 * 接住主进程派发过来的事件(网页弹窗 → 新标签页、焦点在网页里时的浏览器快捷键),
 * 并替 agent 当浏览器宿主(hostClient.ts)。
 */
export function BrowserLayer() {
  const supported = webviewSupported();
  // 能发消息的连接才当 agent 的浏览器宿主(服务端要求 write)
  const canHost = useScopes().has("write");
  useEffect(() => (supported && canHost ? startBrowserHost() : undefined), [supported, canHost]);
  useEffect(() => {
    if (!supported) return;
    // 按下鼠标到松开之间(拖分栏、拖标签页)不让 webview 接鼠标事件;网页里按下的到不了这里,不受影响
    const startDrag = () => browserStore.setDragging(true);
    const endDrag = () => browserStore.setDragging(false);
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent<BrowserOpenDetail>).detail;
      if (typeof detail?.webContentsId === "number" && typeof detail.url === "string")
        browserStore.openFromGuest(detail.webContentsId, detail.url);
    };
    const onCommand = (event: Event) => {
      const detail = (event as CustomEvent<BrowserCommandDetail>).detail;
      if (typeof detail?.webContentsId === "number" && BROWSER_COMMANDS.has(detail.command))
        browserStore.command(detail.webContentsId, detail.command);
    };
    window.addEventListener("pointerdown", startDrag, true);
    window.addEventListener("pointerup", endDrag, true);
    window.addEventListener("pointercancel", endDrag, true);
    window.addEventListener("dragstart", startDrag, true);
    window.addEventListener("dragend", endDrag, true);
    window.addEventListener("drop", endDrag, true);
    window.addEventListener(BROWSER_OPEN_EVENT, onOpen);
    window.addEventListener(BROWSER_COMMAND_EVENT, onCommand);
    return () => {
      window.removeEventListener("pointerdown", startDrag, true);
      window.removeEventListener("pointerup", endDrag, true);
      window.removeEventListener("pointercancel", endDrag, true);
      window.removeEventListener("dragstart", startDrag, true);
      window.removeEventListener("dragend", endDrag, true);
      window.removeEventListener("drop", endDrag, true);
      window.removeEventListener(BROWSER_OPEN_EVENT, onOpen);
      window.removeEventListener(BROWSER_COMMAND_EVENT, onCommand);
    };
  }, [supported]);
  if (!supported) return null;
  return createPortal(<div ref={browserStore.setLayer} className={styles.layer} />, document.body);
}
