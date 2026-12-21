import { useSyncExternalStore } from "react";
import type { BrowserOwner } from "../panels/rightPanelState.ts";
import { BROWSER_PARTITION, type BrowserCommand } from "@zulv/shared/browser";
import {
  webviewDriver,
  webviewSupported,
  type BrowserDriver,
  type WebviewElement,
} from "./driver.ts";
import { createIframeBrowser } from "./iframeDriver.ts";
import { rememberRecent } from "./recent.ts";
import { fitViewport, sameViewport, type Viewport } from "./viewport.ts";

/**
 * 活着的内置浏览器实例(桌面版的 `<webview>`),按 线程 + 标签页 持有。
 *
 * webview 不放进标签页的 DOM 里:全部挂在 App 根上的一个固定层(BrowserLayer 交给 `setLayer`)里,
 * 标签页只放一个占位元素(`show`),这里每帧按占位元素的位置把 webview 盖上去;看不见的时候保持原尺寸移到屏幕外
 * (不用 display:none,也从不移动它的 DOM——那样会重新加载页面)。所以切标签页、切线程都不会丢页面,
 * agent 也能操作当前没在看的线程里的浏览器。
 *
 * 最多 `MAX_LIVE_BROWSERS` 个;超出时回收最久没看过的那个(看得见的不回收),再显示时按标签页记的地址重新加载。
 */

export const MAX_LIVE_BROWSERS = 6;

export interface BrowserLoadError {
  readonly code: number;
  readonly description: string;
  readonly url: string;
}

/** 标签页和工具栏显示用的状态,每次变化都换一个新对象(给 useSyncExternalStore)。 */
export interface BrowserView {
  readonly url: string;
  readonly title: string;
  readonly favicon: string | null;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly error: BrowserLoadError | null;
  /** 每次请求聚焦地址栏(焦点在网页里按 ⌘L)加一。 */
  readonly addressFocusRequest: number;
  /** 谁开的:agent 开的标签页由 agent 通过 `browser_*` 工具操作。 */
  readonly owner: BrowserOwner;
  /** agent 正在(刚刚)操作这个标签页。 */
  readonly agentActive: boolean;
  /** 用户按了"停止 agent 控制":之后 agent 的命令一律拒绝,直到恢复。 */
  readonly agentPaused: boolean;
  /** 视口模拟:网页的视口固定成这个尺寸(CSS 像素);null 是跟着面板走。 */
  readonly viewport: Viewport | null;
  /** 模拟视口放不下面板时的显示缩放(1 是原大小)。 */
  readonly viewportScale: number;
}

export interface LiveBrowser {
  readonly surfaceId: string;
  readonly url: string;
  readonly owner: BrowserOwner;
}

/** 网页的一条控制台消息(给 agent 的 `browser_console`)。 */
export interface ConsoleEntry {
  readonly level: "verbose" | "info" | "warning" | "error";
  readonly text: string;
  readonly source: string;
  readonly at: number;
}

/** agent 操作自己那个标签页用的句柄(hostClient 用)。 */
export interface AgentTab {
  readonly surfaceId: string;
  readonly driver: BrowserDriver;
  readonly view: () => BrowserView;
  readonly console: () => ReadonlyArray<ConsoleEntry>;
  readonly clearConsole: () => void;
  /** 等 dom-ready(新建的实例)。 */
  readonly ready: () => Promise<void>;
  /** 等页面加载完:先等一小会儿看有没有开始导航,在加载就等 did-stop-loading,最多 `timeoutMs`。 */
  readonly settle: (timeoutMs?: number) => Promise<void>;
  /** 标记 agent 正在操作(工具栏和标签页上显示),结束后过一会儿自动熄灭。 */
  readonly busy: <T>(work: () => Promise<T>) => Promise<T>;
}

interface Instance {
  readonly threadId: string;
  readonly surfaceId: string;
  readonly wrapper: HTMLDivElement;
  readonly driver: BrowserDriver;
  /** 能不能后退/前进(webview 能问出来;iframe 只能猜)。 */
  navState: () => Partial<BrowserView>;
  ready: boolean;
  webContentsId: number | null;
  view: BrowserView;
  placeholder: HTMLElement | null;
  lastShownAt: number;
  /** 上一次写进 style 的位置,没变就不写。 */
  lastStyle: string;
  /** 由 `open` 新建、还等着标签页切过去的。 */
  activate: boolean;
  console: ConsoleEntry[];
  readonly readyWaiters: Set<() => void>;
  readonly loadWaiters: Set<() => void>;
  agentTimer: ReturnType<typeof setTimeout> | null;
}

/** 每个标签页留的控制台消息条数。 */
const MAX_CONSOLE = 200;
const CONSOLE_LEVELS = ["verbose", "info", "warning", "error"] as const;
/** agent 的命令结束后"正在操作"再亮这么久(连续的命令之间不闪)。 */
const AGENT_ACTIVE_LINGER_MS = 1500;

/** 屏幕外的 webview 用的尺寸(还从没显示过的,比如网页弹窗变成的新标签页)。 */
const OFFSCREEN_SIZE = { width: 1024, height: 768 };
/** 不算加载失败的错误码:-3 是被新的导航打断。 */
const ABORTED = -3;

const keyOf = (threadId: string, surfaceId: string) => `${threadId}\u0000${surfaceId}`;

const instances = new Map<string, Instance>();
/** 标签页的模拟视口:实例被回收后重新建出来时接着用(关掉标签页才忘掉)。 */
const viewports = new Map<string, Viewport>();
const listeners = new Set<() => void>();
let layer: HTMLElement | null = null;
let frame = 0;
let version = 0;

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function update(instance: Instance, patch: Partial<BrowserView>): void {
  instance.view = { ...instance.view, ...patch };
  emit();
}

function syncNavigation(instance: Instance): Partial<BrowserView> {
  return instance.ready ? instance.navState() : {};
}

const settleLoad = (instance: Instance) => {
  for (const resolve of instance.loadWaiters) resolve();
  instance.loadWaiters.clear();
};

const pushConsole = (instance: Instance, entry: ConsoleEntry) => {
  instance.console.push(entry);
  if (instance.console.length > MAX_CONSOLE) instance.console.shift();
};

function createInstance(
  threadId: string,
  surfaceId: string,
  url: string,
  owner: BrowserOwner,
): Instance {
  const wrapper = document.createElement("div");
  wrapper.dataset["browserFrame"] = surfaceId;
  const base = {
    threadId,
    surfaceId,
    wrapper,
    ready: false,
    webContentsId: null,
    view: {
      url,
      title: "",
      favicon: null,
      loading: true,
      canGoBack: false,
      canGoForward: false,
      error: null,
      addressFocusRequest: 0,
      owner,
      agentActive: false,
      agentPaused: false,
      viewport: viewports.get(keyOf(threadId, surfaceId)) ?? null,
      viewportScale: 1,
    },
    placeholder: null,
    lastShownAt: Date.now(),
    lastStyle: "",
    activate: false,
    console: [],
    readyWaiters: new Set<() => void>(),
    loadWaiters: new Set<() => void>(),
    agentTimer: null,
  };
  return webviewSupported() ? createWebview(base, url) : createFrame(base, url);
}

type InstanceBase = Omit<Instance, "driver" | "navState">;

const markReady = (instance: Instance) => {
  instance.ready = true;
  for (const resolve of instance.readyWaiters) resolve();
  instance.readyWaiters.clear();
};

/** 网页版:iframe 装服务端转发的预览(iframeDriver.ts)。 */
function createFrame(base: InstanceBase, url: string): Instance {
  let instance: Instance;
  const frame = createIframeBrowser(base.threadId, {
    loading: () => update(instance, { loading: true, error: null }),
    loaded: () => {
      update(instance, { loading: false });
      settleLoad(instance);
      const { url: current, title } = instance.view;
      if (instance.view.error === null) rememberRecent({ url: current, title, at: Date.now() });
    },
    ready: () => markReady(instance),
    state: ({ url: next, title, canGoBack }) =>
      update(instance, { url: next, title, canGoBack, canGoForward: true, error: null }),
    console: ({ level, text, source }) =>
      pushConsole(instance, {
        level: (CONSOLE_LEVELS as ReadonlyArray<string>).includes(level)
          ? (level as ConsoleEntry["level"])
          : "info",
        text: text.slice(0, 2000),
        source,
        at: Date.now(),
      }),
    failed: (error) => {
      settleLoad(instance);
      update(instance, { loading: false, error });
    },
  });
  base.wrapper.append(frame.element);
  instance = { ...base, driver: frame.driver, navState: () => ({}) };
  frame.open(url);
  return instance;
}

/** 桌面版:加固过的 webview(主进程在 will-attach-webview 里再管一遍)。 */
function createWebview(base: InstanceBase, url: string): Instance {
  const webview = document.createElement("webview") as WebviewElement;
  webview.setAttribute("partition", BROWSER_PARTITION);
  // 弹窗(window.open、target=_blank)不会真的开窗口:主进程拒绝后派发 BROWSER_OPEN_EVENT,在新标签页里打开
  webview.setAttribute("allowpopups", "");
  // 移到屏幕外时别被节流:agent 还要能操作、截图
  webview.setAttribute("webpreferences", "backgroundThrottling=no");
  webview.setAttribute("src", url);
  webview.style.width = "100%";
  webview.style.height = "100%";
  webview.style.display = "flex";
  base.wrapper.append(webview);
  const instance: Instance = {
    ...base,
    driver: webviewDriver(webview),
    navState: () => ({ canGoBack: webview.canGoBack(), canGoForward: webview.canGoForward() }),
  };
  webview.addEventListener("dom-ready", () => {
    instance.webContentsId = webview.getWebContentsId();
    markReady(instance);
    update(instance, syncNavigation(instance));
  });
  webview.addEventListener("console-message", (event) => {
    const { level, message, sourceId, line } = event as Event & {
      level: number;
      message: string;
      sourceId: string;
      line: number;
    };
    pushConsole(instance, {
      level: CONSOLE_LEVELS[level] ?? "info",
      text: message.slice(0, 2000),
      source: sourceId === "" ? "" : `${sourceId}:${line}`,
      at: Date.now(),
    });
  });
  webview.addEventListener("did-start-loading", () =>
    update(instance, { loading: true, error: null }),
  );
  webview.addEventListener("did-stop-loading", () => {
    update(instance, { loading: false, ...syncNavigation(instance) });
    settleLoad(instance);
    const { url: current, title } = instance.view;
    if (instance.view.error === null) rememberRecent({ url: current, title, at: Date.now() });
  });
  webview.addEventListener("did-navigate", (event) => {
    const { url: next } = event as Event & { url: string };
    update(instance, { url: next, error: null, favicon: null, ...syncNavigation(instance) });
  });
  webview.addEventListener("did-navigate-in-page", (event) => {
    const { url: next, isMainFrame } = event as Event & { url: string; isMainFrame: boolean };
    if (isMainFrame) update(instance, { url: next, ...syncNavigation(instance) });
  });
  webview.addEventListener("page-title-updated", (event) =>
    update(instance, { title: (event as Event & { title: string }).title }),
  );
  webview.addEventListener("page-favicon-updated", (event) => {
    const favicon = (event as Event & { favicons: string[] }).favicons[0];
    update(instance, {
      favicon: favicon !== undefined && /^https?:/.test(favicon) ? favicon : null,
    });
  });
  webview.addEventListener("did-fail-load", (event) => {
    const failure = event as Event & {
      errorCode: number;
      errorDescription: string;
      validatedURL: string;
      isMainFrame: boolean;
    };
    if (!failure.isMainFrame || failure.errorCode === ABORTED) return;
    settleLoad(instance);
    update(instance, {
      loading: false,
      error: {
        code: failure.errorCode,
        description: failure.errorDescription,
        url: failure.validatedURL,
      },
    });
  });
  webview.addEventListener("render-process-gone", () =>
    update(instance, {
      loading: false,
      error: { code: 0, description: "render-process-gone", url: instance.view.url },
    }),
  );
  return instance;
}

const sizeStyle = ({ width, height }: Viewport) => `width:${width}px;height:${height}px`;
/** 缩小显示的网页画一圈细线,看得出视口的边界。 */
const scaleStyle = (scale: number) =>
  `transform:scale(${scale});transform-origin:0 0;outline:1px solid var(--border-strong)`;

/** 看得见的实例盖到占位元素上,其余保持尺寸移到屏幕外。有看得见的就每帧跟一次(分栏拖动、动画都能跟上)。 */
function position(): void {
  frame = 0;
  let tracking = false;
  let rescaled = false;
  for (const instance of instances.values()) {
    const placeholder = instance.placeholder;
    let style: string;
    let visible = false;
    const rect =
      placeholder !== null && placeholder.isConnected && instance.view.error === null
        ? placeholder.getBoundingClientRect()
        : null;
    if (placeholder !== null) tracking = true;
    const emulated = instance.view.viewport;
    let scale = 1;
    if (rect !== null && rect.width >= 1 && rect.height >= 1) {
      visible = true;
      if (emulated === null)
        style = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
      else {
        const fit = fitViewport(rect, emulated);
        scale = fit.scale;
        style = `left:${rect.left + fit.left}px;top:${rect.top + fit.top}px;${sizeStyle(fit)};${scaleStyle(fit.scale)}`;
      }
    } else {
      // 保持上次的尺寸:网页不会因为被藏起来而重新排版;模拟视口时就是那个尺寸
      const size =
        (emulated === null ? null : sizeStyle(emulated)) ??
        /width:[^;]+;height:[^;]+/.exec(instance.lastStyle)?.[0] ??
        `width:${OFFSCREEN_SIZE.width}px;height:${OFFSCREEN_SIZE.height}px`;
      // agent 的标签页要在看不见时也能被点击、截图:移到视口外的 webview 不再渲染(sendInputEvent 不生效、
      // capturePage 报 UnknownVizError),所以把它透明地停在视口里(比窗口大的模拟视口缩小到放得下);
      // 用户的标签页照旧移到视口外,省得一直渲染
      const parked =
        emulated === null
          ? ""
          : `${scaleStyle(fitViewport({ width: innerWidth, height: innerHeight }, emulated, 0).scale)};`;
      style =
        instance.view.owner === "agent"
          ? `left:0;top:0;${size};${parked}opacity:0;pointer-events:none;z-index:-1`
          : `left:-100000px;top:0;${size}`;
    }
    if (visible && scale !== instance.view.viewportScale) {
      instance.view = { ...instance.view, viewportScale: scale };
      rescaled = true;
    }
    if (style !== instance.lastStyle) {
      instance.lastStyle = style;
      instance.wrapper.style.cssText = `position:fixed;${style}`;
      instance.wrapper.toggleAttribute("data-visible", visible);
    }
  }
  if (rescaled) emit();
  if (tracking) schedule();
}

function schedule(): void {
  if (frame === 0 && typeof requestAnimationFrame !== "undefined")
    frame = requestAnimationFrame(position);
}

function mount(instance: Instance): void {
  if (layer !== null && instance.wrapper.parentElement !== layer) {
    position();
    layer.append(instance.wrapper);
  }
}

function remove(key: string): void {
  const instance = instances.get(key);
  if (instance === undefined) return;
  instances.delete(key);
  instance.wrapper.remove();
}

/** 回收时要考虑的实例:看得见的、刚由 `open` 建出来还没被领走的(`keep`)不回收。 */
export interface EvictionCandidate {
  readonly key: string;
  readonly keep: boolean;
  readonly lastShownAt: number;
}

/** 超出上限时要回收哪些:最久没看过的先走。纯函数,方便测试。 */
export function pickEvictions(candidates: ReadonlyArray<EvictionCandidate>, max: number): string[] {
  const excess = candidates.length - max;
  if (excess <= 0) return [];
  return candidates
    .filter((candidate) => !candidate.keep)
    .sort((a, b) => a.lastShownAt - b.lastShownAt)
    .slice(0, excess)
    .map((candidate) => candidate.key);
}

function evict(): void {
  const candidates = [...instances.entries()].map(([key, instance]) => ({
    key,
    // agent 的标签页也不回收:回收了 agent 手上的页面就没了
    keep: instance.placeholder !== null || instance.activate || instance.view.owner === "agent",
    lastShownAt: instance.lastShownAt,
  }));
  for (const key of pickEvictions(candidates, MAX_LIVE_BROWSERS)) remove(key);
}

function ensure(
  threadId: string,
  surfaceId: string,
  url: string,
  owner: BrowserOwner = "user",
): Instance {
  const key = keyOf(threadId, surfaceId);
  let instance = instances.get(key);
  if (instance === undefined) {
    instance = createInstance(threadId, surfaceId, url, owner);
    instances.set(key, instance);
    mount(instance);
    evict();
    emit();
  }
  return instance;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function agentHandle(instance: Instance): AgentTab {
  return {
    surfaceId: instance.surfaceId,
    driver: instance.driver,
    view: () => instance.view,
    console: () => instance.console,
    clearConsole: () => void (instance.console = []),
    // 最多等 10 秒(iframe 里的页面可能根本没有桥接脚本):之后的调用自己会报出原因
    ready: () =>
      instance.ready
        ? Promise.resolve()
        : Promise.race([
            new Promise<void>((resolve) => instance.readyWaiters.add(resolve)),
            sleep(10_000),
          ]),
    async settle(timeoutMs = 10_000) {
      await sleep(150);
      if (!instance.view.loading) return;
      await Promise.race([
        new Promise<void>((resolve) => instance.loadWaiters.add(resolve)),
        sleep(timeoutMs),
      ]);
    },
    async busy(work) {
      if (instance.agentTimer !== null) clearTimeout(instance.agentTimer);
      instance.agentTimer = null;
      if (!instance.view.agentActive) update(instance, { agentActive: true });
      try {
        return await work();
      } finally {
        instance.agentTimer = setTimeout(() => {
          instance.agentTimer = null;
          update(instance, { agentActive: false });
        }, AGENT_ACTIVE_LINGER_MS);
      }
    },
  };
}

const byWebContents = (webContentsId: number) =>
  [...instances.values()].find((instance) => instance.webContentsId === webContentsId);

/** 新标签页的 id:随机的一段,线程里的、服务端起的(agent 开的)都不会撞。 */
export const newBrowserSurfaceId = (): string =>
  `browser:${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`;

export const browserStore = {
  /** App 根上的固定层;webview 都挂在这里面。 */
  setLayer: (element: HTMLElement | null): void => {
    layer = element;
    if (element !== null) for (const instance of instances.values()) mount(instance);
  },

  /** 拖分栏、拖标签页经过网页时,别让 webview 把鼠标事件吞掉。 */
  setDragging: (dragging: boolean): void => {
    if (layer !== null) layer.toggleAttribute("data-dragging", dragging);
  },

  /** 标签页显示出来:没有实例就按 `url` 建一个,并盖到占位元素上。 */
  show: (
    threadId: string,
    surfaceId: string,
    url: string,
    placeholder: HTMLElement,
    owner: BrowserOwner = "user",
  ): void => {
    const instance = ensure(threadId, surfaceId, url, owner);
    instance.placeholder = placeholder;
    instance.lastShownAt = Date.now();
    instance.activate = false;
    evict();
    position();
  },

  /** 标签页不显示了(切走、换线程、面板收起):实例留着,移到屏幕外。 */
  hide: (threadId: string, surfaceId: string, placeholder: HTMLElement): void => {
    const instance = instances.get(keyOf(threadId, surfaceId));
    if (instance === undefined || instance.placeholder !== placeholder) return;
    instance.placeholder = null;
    instance.lastShownAt = Date.now();
    position();
  },

  /** 关掉标签页:页面一起销毁。 */
  destroy: (threadId: string, surfaceId: string): void => {
    viewports.delete(keyOf(threadId, surfaceId));
    if (!instances.has(keyOf(threadId, surfaceId))) return;
    remove(keyOf(threadId, surfaceId));
    emit();
  },

  /** 视口模拟:固定成这个尺寸,null 取消(跟着面板走)。 */
  setViewport: (threadId: string, surfaceId: string, viewport: Viewport | null): void => {
    const key = keyOf(threadId, surfaceId);
    if (viewport === null) viewports.delete(key);
    else viewports.set(key, viewport);
    const instance = instances.get(key);
    if (instance === undefined || sameViewport(instance.view.viewport, viewport)) return;
    update(instance, { viewport });
    position();
  },

  /**
   * 在这个线程里新开一个实例(网页弹窗、agent 的标签页);线程的右侧面板会把它补成标签页并切过去(`takeActivation`)。
   * 给了 `surfaceId` 就用这个标签页(已有标签页、只是实例没了,比如刷新过页面)。
   */
  open: (
    threadId: string,
    url: string,
    owner: BrowserOwner = "user",
    surfaceId: string = newBrowserSurfaceId(),
  ): string => {
    const instance = ensure(threadId, surfaceId, url, owner);
    instance.activate = true;
    emit();
    return surfaceId;
  },

  /** 网页里的弹窗:在它所在的线程里新开一个标签页。 */
  openFromGuest: (webContentsId: number, url: string): void => {
    const source = byWebContents(webContentsId);
    if (source !== undefined) browserStore.open(source.threadId, url);
  },

  /** 焦点在网页里按下的浏览器快捷键。 */
  command: (webContentsId: number, command: BrowserCommand): void => {
    const instance = byWebContents(webContentsId);
    if (instance === undefined) return;
    if (command === "focus-address")
      update(instance, { addressFocusRequest: instance.view.addressFocusRequest + 1 });
    else if (command === "reload") instance.driver.reload();
    else if (command === "back") instance.driver.back();
    else instance.driver.forward();
  },

  /** 这个线程里由 `open` 建出、还等着切过去的标签页,取一次就清掉。 */
  takeActivation: (threadId: string): string | null => {
    for (const instance of instances.values())
      if (instance.threadId === threadId && instance.activate) {
        instance.activate = false;
        return instance.surfaceId;
      }
    return null;
  },

  list: (threadId: string): LiveBrowser[] => {
    return [...instances.values()]
      .filter((instance) => instance.threadId === threadId)
      .map((instance) => ({
        surfaceId: instance.surfaceId,
        url: instance.view.url,
        owner: instance.view.owner,
      }));
  },

  view: (threadId: string, surfaceId: string): BrowserView | undefined => {
    return instances.get(keyOf(threadId, surfaceId))?.view;
  },

  driver: (threadId: string, surfaceId: string): BrowserDriver | undefined => {
    const instance = instances.get(keyOf(threadId, surfaceId));
    return instance?.ready === true ? instance.driver : undefined;
  },

  /** 停止 / 恢复 agent 对这个标签页的控制。 */
  setAgentPaused: (threadId: string, surfaceId: string, paused: boolean): void => {
    const instance = instances.get(keyOf(threadId, surfaceId));
    if (instance !== undefined) update(instance, { agentPaused: paused });
  },

  /** 这个线程里 agent 自己的那个标签页;没有是 null。 */
  agentTab: (threadId: string): AgentTab | null => {
    const instance = [...instances.values()].find(
      (candidate) => candidate.threadId === threadId && candidate.view.owner === "agent",
    );
    return instance === undefined ? null : agentHandle(instance);
  },

  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },

  version: (): number => version,
};

/** 一个标签页的浏览器状态;还没有实例(新标签页、被回收了)是 undefined。 */
export function useBrowserView(threadId: string, surfaceId: string): BrowserView | undefined {
  const get = () => browserStore.view(threadId, surfaceId);
  return useSyncExternalStore(browserStore.subscribe, get, get);
}

/** store 有变化就重新渲染(标签页标题、图标这类要读多个实例的地方用)。 */
export function useBrowserVersion(): number {
  return useSyncExternalStore(browserStore.subscribe, browserStore.version, browserStore.version);
}
