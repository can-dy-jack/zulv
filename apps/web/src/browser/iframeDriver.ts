import { previewable } from "@zulv/shared/browser";
import type { BrowserDriver } from "./driver.ts";

/**
 * 网页版的浏览器实例:iframe 里装服务端为 `localhost:端口` 开的转发(`openPreview`,见服务端 browser/forward.ts),
 * 页面里有服务端注入的桥接脚本(browser/bridge.ts),父子之间只靠 postMessage(严格核对来源)。
 * 能导航、执行脚本(快照、点击、元素选择都靠它)、收控制台;不能截图,也发不了可信的鼠标键盘事件。
 * 只能打开服务端本机的回环地址。
 */

/** `BrowserLoadError.code`:网页版只能预览服务端本机的地址。 */
export const REMOTE_ONLY = -1001;
/** 等桥接脚本说"准备好了"最多这么久。 */
const BRIDGE_WAIT_MS = 5000;
const CALL_TIMEOUT_MS = 25_000;
export const PREVIEW_PARAM = "zulv_preview";

export interface FrameEvents {
  loading(): void;
  loaded(): void;
  ready(): void;
  state(state: { url: string; title: string; canGoBack: boolean }): void;
  console(entry: { level: string; text: string; source: string }): void;
  failed(error: { code: number; description: string; url: string }): void;
}

interface Preview {
  /** 转发端口的来源(`http://<页面的主机名>:<端口>`)。 */
  readonly origin: string;
  /** 目标的来源(`http://localhost:5173`)。 */
  readonly target: string;
}

/** 在地址(不动锚点)的查询里加一个参数。 */
export function withParam(path: string, name: string, value: string): string {
  const hash = path.indexOf("#");
  const base = hash === -1 ? path : path.slice(0, hash);
  const anchor = hash === -1 ? "" : path.slice(hash);
  return `${base}${base.includes("?") ? "&" : "?"}${name}=${encodeURIComponent(value)}${anchor}`;
}

/** 预览地址 → 目标地址(地址栏显示、给 agent 看的都是目标地址)。 */
export function toTarget(url: string, preview: Preview | null): string {
  return preview !== null && url.startsWith(preview.origin)
    ? preview.target + url.slice(preview.origin.length)
    : url;
}

/**
 * 往页面的焦点里输入文字:先用 `execCommand("insertText")`(和真的打字一样进撤销栈、触发 input 事件);
 * 页面没拿到焦点时它不干活,退回直接改 value 并补发 input / change 事件(React 之类的受控输入框也认)。
 */
export function insertTextScript(text: string): string {
  return `(() => {
  const text = ${JSON.stringify(text)};
  const el = document.activeElement;
  if (document.execCommand("insertText", false, text)) return true;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, el.value.slice(0, start) + text + el.value.slice(end));
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  if (el instanceof HTMLElement && el.isContentEditable) {
    el.append(text);
    el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
    return true;
  }
  throw new Error("Nothing editable has focus.");
})()`;
}

export function createIframeBrowser(
  threadId: string,
  events: FrameEvents,
): { element: HTMLIFrameElement; driver: BrowserDriver; open: (url: string) => void } {
  const iframe = document.createElement("iframe");
  // 转发端口和 zulv 不同源,allow-same-origin 只是让预览页面能用它自己的存储,碰不到 zulv 的
  iframe.setAttribute(
    "sandbox",
    "allow-scripts allow-forms allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals",
  );
  iframe.setAttribute("allow", "clipboard-write; fullscreen");
  iframe.style.cssText = "width:100%;height:100%;border:0;display:block";

  let preview: Preview | null = null;
  let bridgeReady = false;
  let nextId = 1;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  const readyWaiters = new Set<() => void>();

  window.addEventListener("message", (event) => {
    if (
      event.source !== iframe.contentWindow ||
      preview === null ||
      event.origin !== preview.origin
    )
      return;
    const data = event.data as Record<string, unknown> | null;
    if (data === null || typeof data !== "object" || data["zulvBridge"] !== 1) return;
    if (typeof data["reply"] === "number") {
      const entry = pending.get(data["reply"]);
      pending.delete(data["reply"]);
      if (typeof data["error"] === "string") entry?.reject(new Error(data["error"]));
      else entry?.resolve(data["result"]);
      return;
    }
    const text = (key: string, fallback = "") =>
      typeof data[key] === "string" ? data[key] : fallback;
    const kind = data["event"];
    if (kind === "ready" || kind === "state") {
      if (kind === "ready") {
        bridgeReady = true;
        for (const resolve of readyWaiters) resolve();
        readyWaiters.clear();
        events.ready();
      }
      events.state({
        url: toTarget(text("url"), preview),
        title: text("title"),
        canGoBack: data["canGoBack"] === true,
      });
    } else if (kind === "unload") {
      bridgeReady = false;
      events.loading();
    } else if (kind === "console")
      events.console({
        level: text("level", "info"),
        text: text("text"),
        source: toTarget(text("source"), preview),
      });
  });
  iframe.addEventListener("load", () => events.loaded());

  const waitForBridge = () =>
    bridgeReady
      ? Promise.resolve()
      : new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            readyWaiters.delete(done);
            reject(
              new Error(
                "The page has no zulv bridge (it is not an HTML page, or it blocks injected scripts).",
              ),
            );
          }, BRIDGE_WAIT_MS);
          const done = () => {
            clearTimeout(timer);
            resolve();
          };
          readyWaiters.add(done);
        });

  async function call(op: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    await waitForBridge();
    const target = preview;
    if (target === null) throw new Error("No page is open.");
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("The page did not answer in time."));
      }, CALL_TIMEOUT_MS);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      iframe.contentWindow?.postMessage({ zulvBridge: 1, id, op, ...extra }, target.origin);
    });
  }

  async function open(url: string): Promise<void> {
    if (!previewable(url)) {
      events.failed({ code: REMOTE_ONLY, description: "remote-only", url });
      return;
    }
    const parsed = new URL(url);
    events.loading();
    // 同一个目标:转发已经开着、cookie 也有了,直接换地址
    if (preview !== null && parsed.origin === preview.target) {
      bridgeReady = false;
      iframe.src = `${preview.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
      return;
    }
    try {
      // 用到时才取连接:这个模块会被单元测试(没有页面环境)间接 import
      const { connection } = await import("../state/runtime.ts");
      const opened = await connection.request("openPreview", { threadId, url });
      preview = { origin: `http://${location.hostname}:${opened.port}`, target: opened.target };
      bridgeReady = false;
      iframe.src = `${preview.origin}${withParam(opened.path, PREVIEW_PARAM, opened.ticket)}`;
    } catch (error) {
      events.failed({
        code: -1,
        description: error instanceof Error ? error.message : String(error),
        url,
      });
    }
  }

  const driver: BrowserDriver = {
    kind: "iframe",
    navigate: (url) => void open(url),
    back: () => void call("back").catch(() => {}),
    forward: () => void call("forward").catch(() => {}),
    reload: () => void call("reload").catch(() => {}),
    stop: () => {},
    openDevTools: () => {},
    evaluate: (code) => call("evaluate", { code }),
    screenshot: () =>
      Promise.reject(new Error("Screenshots are not available in the web version.")),
    focus: () => iframe.focus(),
    sendInput: () => {
      throw new Error("Trusted input events are not available in the web version.");
    },
    insertText: async (text) => {
      await call("evaluate", { code: insertTextScript(text) });
    },
  };
  return { element: iframe, driver, open: (url) => void open(url) };
}
