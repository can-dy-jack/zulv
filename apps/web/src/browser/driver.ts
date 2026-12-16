/**
 * 一个浏览器实例能做的事。桌面版的实现是 `<webview>`(webviewDriver);以后网页版的 iframe + bridge、
 * 或者换成 WebContentsView,只需要另写一个实现,上层(标签页、store、agent 控制)不变。
 */
export interface BrowserDriver {
  readonly navigate: (url: string) => void;
  readonly back: () => void;
  readonly forward: () => void;
  readonly reload: () => void;
  readonly stop: () => void;
  readonly openDevTools: () => void;
  /** 在页面里执行一段脚本,返回结果(要能被结构化克隆)。 */
  readonly evaluate: (code: string) => Promise<unknown>;
  /** 截当前可见区域(或其中一块,页面的 CSS 像素),PNG 的 data URL。 */
  readonly screenshot: (rect?: BrowserRect) => Promise<string>;
  readonly focus: () => void;
  /** 发一个可信的鼠标/键盘事件(坐标是页面视口里的 CSS 像素)。 */
  readonly sendInput: (event: BrowserInputEvent) => void;
  /** 往当前焦点里输入文字(像输入法上屏一样,会触发 input 事件)。 */
  readonly insertText: (text: string) => Promise<void>;
}

export interface BrowserRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Electron `sendInputEvent` 的参数(只列用到的)。 */
export type BrowserInputEvent =
  | {
      readonly type: "mouseMove" | "mouseDown" | "mouseUp";
      readonly x: number;
      readonly y: number;
      readonly button?: "left" | "right" | "middle";
      readonly clickCount?: number;
      readonly modifiers?: ReadonlyArray<string>;
    }
  | {
      readonly type: "keyDown" | "keyUp" | "char";
      readonly keyCode: string;
      readonly modifiers?: ReadonlyArray<string>;
    };

/**
 * Electron `<webview>` 上我们用到的那部分(网页不依赖 electron 包,只声明这些)。
 * 方法只有挂进文档、`dom-ready` 以后才能调用。
 */
export interface WebviewElement extends HTMLElement {
  src: string;
  partition: string;
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  isLoading(): boolean;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  stop(): void;
  openDevTools(): void;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  capturePage(rect?: BrowserRect): Promise<{ toDataURL(): string }>;
  getWebContentsId(): number;
  sendInputEvent(event: BrowserInputEvent): void;
  insertText(text: string): Promise<void>;
}

/** 当前页面能不能用 `<webview>`:只有桌面壳打开了 webviewTag 时 Electron 才注册这个元素。 */
export function webviewSupported(): boolean {
  return typeof customElements !== "undefined" && customElements.get("webview") !== undefined;
}

export function webviewDriver(webview: WebviewElement): BrowserDriver {
  return {
    navigate: (url) => void webview.loadURL(url).catch(() => {}),
    back: () => webview.goBack(),
    forward: () => webview.goForward(),
    reload: () => webview.reload(),
    stop: () => webview.stop(),
    openDevTools: () => webview.openDevTools(),
    evaluate: (code) => webview.executeJavaScript(code),
    screenshot: async (rect) => (await webview.capturePage(rect)).toDataURL(),
    focus: () => webview.focus(),
    sendInput: (event) => webview.sendInputEvent(event),
    insertText: (text) => webview.insertText(text),
  };
}
