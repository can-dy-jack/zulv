/**
 * 桌面菜单栏图标（Tray）浮层在桌面壳和网页之间共用的约定。
 * 桌面壳没有 preload：主进程 → 浮层页面通过 `executeJavaScript` 派发 CustomEvent，
 * 浮层页面 → 主进程通过 `window.open("zulv-tray://…")` 由主进程的 `setWindowOpenHandler` 拦截执行。
 */

/** 菜单栏浮层加载的独立轻量路径（不挂主应用壳、侧栏和通知，只查余额）。 */
export const TRAY_ROUTE = "/tray";

/** 浮层每次被点开显示时，主进程在浮层页面里派发这个事件，页面据此按缓存策略刷新余额。 */
export const TRAY_REFRESH_EVENT = "zulv:tray-refresh";

/** 菜单栏图标显隐状态变化（或主窗口加载完成）时，主进程向主窗口派发该事件（detail: `{ enabled: boolean }`）。 */
export const TRAY_STATE_EVENT = "zulv:tray-state";

/** 主窗口缓存菜单栏图标开关的 localStorage 键，保证打开设置页首帧不闪。 */
export const TRAY_ENABLED_STORAGE_KEY = "zulv.tray.enabled";

const TRAY_ACTION_SCHEME = "zulv-tray://";

export const TRAY_ACTIONS = [
  "open-app",
  "open-usage",
  "open-settings",
  "close",
  "show-icon",
  "hide-icon",
] as const;
export type TrayAction = (typeof TRAY_ACTIONS)[number];

const TRAY_ACTION_SET: ReadonlySet<string> = new Set(TRAY_ACTIONS);

/** 拼出供浮层页面通过 `window.open` 通知主进程执行的固定地址。 */
export const trayActionUrl = (action: TrayAction): string => `${TRAY_ACTION_SCHEME}${action}`;

/** 主进程在 `setWindowOpenHandler` 里识别浮层发出的内部动作；不是合法动作一律返回 null。 */
export function parseTrayAction(url: string): TrayAction | null {
  if (!url.startsWith(TRAY_ACTION_SCHEME)) return null;
  const action = url.slice(TRAY_ACTION_SCHEME.length).replace(/\/+$/, "");
  return TRAY_ACTION_SET.has(action) ? (action as TrayAction) : null;
}

/** 把服务端启动地址（带 `#token=…`）改写成菜单栏浮层地址（保留同源和 hash 令牌）。 */
export function buildTrayUrl(serverUrl: string): string {
  const parsed = new URL(serverUrl);
  parsed.pathname = TRAY_ROUTE;
  parsed.search = "";
  return parsed.toString();
}

const TRAY_HEIGHT_TITLE_PREFIX = "zulv-tray-height:";

/** 浮层页面通过修改 `document.title` 向主进程上报自身内容高度（零 preload）。 */
export const formatTrayHeightTitle = (height: number): string =>
  `${TRAY_HEIGHT_TITLE_PREFIX}${Math.round(height)}`;

/** 主进程从 `page-title-updated` 里解析浮层上报的内容高度；非上报标题返回 null。 */
export function parseTrayHeightTitle(title: string): number | null {
  if (!title.startsWith(TRAY_HEIGHT_TITLE_PREFIX)) return null;
  const raw = Number(title.slice(TRAY_HEIGHT_TITLE_PREFIX.length));
  return Number.isInteger(raw) && raw > 0 ? raw : null;
}
