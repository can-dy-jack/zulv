import type { ContextMenuParams, MenuItemConstructorOptions, WebPreferences } from "electron";
import { BROWSER_PARTITION, type BrowserCommand } from "@zulv/shared/browser";
import { parseChord, SHORTCUTS, type ShortcutId } from "@zulv/shared/shortcuts";
import type { BrowserMessages } from "./i18n.ts";
import { guestNavigationAllowed } from "./navigation.ts";

/**
 * 内置浏览器(网页里的 `<webview>`)在主进程这边的规则。这里只放纯函数(有测试),接线在 main.ts。
 * webview 里跑的是任意网页:不给 preload、不给 Node、强制沙箱,分区固定成 `BROWSER_PARTITION`,只许 http(s)。
 */

/**
 * `will-attach-webview`:不管页面在标签上写了什么,一律改成加固过的设置(原地修改两个参数)。
 * 返回 false 表示起始地址不允许,调用方应当 `preventDefault()` 拒绝挂载。
 */
export function hardenWebviewAttach(
  webPreferences: WebPreferences,
  params: Record<string, string>,
): boolean {
  delete webPreferences.preload;
  webPreferences.nodeIntegration = false;
  webPreferences.nodeIntegrationInSubFrames = false;
  webPreferences.contextIsolation = true;
  webPreferences.sandbox = true;
  webPreferences.webSecurity = true;
  webPreferences.allowRunningInsecureContent = false;
  webPreferences.webviewTag = false;
  delete params["preload"];
  params["partition"] = BROWSER_PARTITION;
  const src = params["src"] ?? "";
  return src === "" || guestNavigationAllowed(src);
}

export interface GuestInput {
  readonly type: string;
  readonly key: string;
  readonly meta: boolean;
  readonly control: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

/** 焦点在网页里时也要归 zulv 的按键:浏览器自己的(交给对应标签页),或应用的全局快捷键(交给页面的命令)。 */
export type GuestShortcut = { readonly browser: BrowserCommand } | { readonly app: ShortcutId };

/** 浏览器自己的快捷键;⌘L、⌘[、⌘] 在网页里时优先于同键位的应用命令(聚焦输入框、前进后退)。 */
const BROWSER_KEYS: ReadonlyArray<readonly [string, BrowserCommand]> = [
  ["mod+l", "focus-address"],
  ["mod+r", "reload"],
  ["mod+[", "back"],
  ["mod+]", "forward"],
];

/** 留给网页自己的应用快捷键:⌘F 在网页里应当是网页内查找,不是对话内查找。 */
const LEFT_TO_PAGE: ReadonlySet<ShortcutId> = new Set(["find-in-thread"]);

function matches(input: GuestInput, keys: string, mac: boolean): boolean {
  const chord = parseChord(keys);
  const mod = mac ? input.meta : input.control;
  if ((mac ? input.control : input.meta) || input.alt) return false;
  return mod === chord.mod && input.shift === chord.shift && input.key.toLowerCase() === chord.key;
}

/** `before-input-event` 里的一次按键该不该拦下来交给 zulv;null 是照常交给网页。 */
export function guestShortcut(input: GuestInput, platform: NodeJS.Platform): GuestShortcut | null {
  if (input.type !== "keyDown") return null;
  const mac = platform === "darwin";
  for (const [keys, command] of BROWSER_KEYS)
    if (matches(input, keys, mac)) return { browser: command };
  for (const id of Object.keys(SHORTCUTS) as ShortcutId[])
    if (!LEFT_TO_PAGE.has(id) && matches(input, SHORTCUTS[id].keys, mac)) return { app: id };
  return null;
}

export interface GuestMenuActions {
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  readonly back: () => void;
  readonly forward: () => void;
  readonly reload: () => void;
  readonly copyText: (text: string) => void;
  /** 交给系统浏览器(地址已经过 http(s) 检查)。 */
  readonly openExternal: (url: string) => void;
  readonly inspect: (x: number, y: number) => void;
}

const isWebUrl = (url: string) => url !== "about:blank" && guestNavigationAllowed(url);

/** 网页里的右键菜单:链接、选中文字、输入框各有各的项,最后总是导航和"检查元素"。 */
export function buildGuestContextMenu(
  params: Pick<
    ContextMenuParams,
    "x" | "y" | "linkURL" | "selectionText" | "isEditable" | "pageURL" | "editFlags"
  >,
  m: BrowserMessages,
  actions: GuestMenuActions,
): MenuItemConstructorOptions[] {
  const separator: MenuItemConstructorOptions = { type: "separator" };
  const groups: MenuItemConstructorOptions[][] = [];
  if (isWebUrl(params.linkURL))
    groups.push([
      { label: m.openLinkExternally, click: () => actions.openExternal(params.linkURL) },
      { label: m.copyLink, click: () => actions.copyText(params.linkURL) },
    ]);
  if (params.isEditable)
    groups.push([
      { role: "undo", label: m.undo, enabled: params.editFlags.canUndo },
      { role: "redo", label: m.redo, enabled: params.editFlags.canRedo },
      separator,
      { role: "cut", label: m.cut, enabled: params.editFlags.canCut },
      { role: "copy", label: m.copy, enabled: params.editFlags.canCopy },
      { role: "paste", label: m.paste, enabled: params.editFlags.canPaste },
      { role: "selectAll", label: m.selectAll, enabled: params.editFlags.canSelectAll },
    ]);
  else if (params.selectionText.trim() !== "") groups.push([{ role: "copy", label: m.copy }]);
  groups.push([
    { label: m.back, enabled: actions.canGoBack, click: actions.back },
    { label: m.forward, enabled: actions.canGoForward, click: actions.forward },
    { label: m.reload, click: actions.reload },
  ]);
  if (isWebUrl(params.pageURL))
    groups.push([
      { label: m.openPageExternally, click: () => actions.openExternal(params.pageURL) },
      { label: m.copyPageUrl, click: () => actions.copyText(params.pageURL) },
    ]);
  groups.push([{ label: m.inspect, click: () => actions.inspect(params.x, params.y) }]);
  return groups.flatMap((group, index) => (index === 0 ? group : [separator, ...group]));
}

/** 去掉 UA 里的 `Electron/x`、`zulv/x`:不少网站(比如一些登录页)会拒绝认得出的 Electron 应用。 */
export const browserUserAgent = (userAgent: string): string =>
  userAgent.replace(/\s(?:zulv|Electron)\/\S+/g, "");

/** 内置浏览器分区里允许的权限:写剪贴板(网页的"复制"按钮)和全屏(视频),其余一律拒绝。 */
export const guestPermissionAllowed = (permission: string): boolean =>
  permission === "clipboard-sanitized-write" || permission === "fullscreen";
