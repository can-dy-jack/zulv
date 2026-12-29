/**
 * 线程右侧面板:一个开关、一排标签页,每个标签页是一种"面板"——
 * 终端(可以开多个,每个标签页里最多左右/上下分成 4 格)、diff(只有一个)、源代码管理(只有一个)、文件(只有一个,
 * 先是文件树,点开文件或对话里的文件链接后看内容)、浏览器(可以开多个,桌面版才有;网页本身由 `browser/browserStore.ts` 持有)。
 * 这里只放纯状态和它的变换(有测试),渲染在 `RightPanel.tsx`,接线在 `thread/ThreadView.tsx`。
 * 状态按线程记在 localStorage(`zulv.right-panel`),刷新后标签页还在;终端进程在服务端,接回即可。
 */

export const MAX_PANES_PER_TERMINAL_TAB = 4;

export type SplitDirection = "horizontal" | "vertical";

/** diff 看什么:整分支(worktree 线程)、最近一轮有改动的、指定的一轮。 */
export type DiffScope =
  | { readonly kind: "branch" }
  | { readonly kind: "latest" }
  | { readonly kind: "turn"; readonly runId: string };

export type Surface =
  | {
      readonly kind: "terminal";
      readonly id: string;
      /** 这个标签页里的终端(分屏的每一格),至少一个。 */
      readonly terminalIds: ReadonlyArray<string>;
      readonly activeTerminalId: string;
      /** horizontal = 左右并排,vertical = 上下堆叠。 */
      readonly split: SplitDirection;
    }
  | { readonly kind: "diff"; readonly id: "diff"; readonly scope: DiffScope }
  | { readonly kind: "git"; readonly id: "git" }
  | {
      readonly kind: "file";
      readonly id: "file";
      /** 相对线程的工作目录;null 是在看文件树。 */
      readonly path: string | null;
      /** 要跳到的行(从 1 开始);null 是从头看。 */
      readonly line: number | null;
      /** 每次打开都变:再点一次同一个文件同一行也会重新跳过去。不存。 */
      readonly openedAt: number;
    }
  | {
      readonly kind: "browser";
      /** `browser:` + 一段随机字符(见 browserStore 的 newBrowserSurfaceId)。 */
      readonly id: string;
      /** 当前地址(网页里导航后跟着更新,刷新/被回收后按它重新加载);空是新标签页。 */
      readonly url: string;
      /** 谁开的:agent 开的标签页由 agent 操作(阶段 3)。 */
      readonly owner: BrowserOwner;
    };

export type BrowserOwner = "user" | "agent";

export type SurfaceKind = Surface["kind"];
export interface RightPanelState {
  readonly open: boolean;
  /** null:面板开着但还没有标签页,显示"打开一个面板"的列表。 */
  readonly activeId: string | null;
  /** 数组顺序就是标签页顺序。 */
  readonly surfaces: ReadonlyArray<Surface>;
  /** 对话区让出宽度,右侧面板占满。 */
  readonly maximized: boolean;
}

export const EMPTY_RIGHT_PANEL: RightPanelState = {
  open: false,
  activeId: null,
  surfaces: [],
  maximized: false,
};

const TERMINAL_ID = /^term-(\d+)$/;

/** `term-3` → 3;不是这种写法(旧数据、别的客户端起的)的返回 null。 */
export function terminalNumber(terminalId: string): number | null {
  const match = TERMINAL_ID.exec(terminalId);
  return match === null ? null : Number(match[1]);
}

/** 新终端的 id:没被用过的最小 `term-N`(含服务端还记着的)。 */
export function nextTerminalId(state: RightPanelState, known: ReadonlyArray<string> = []): string {
  const used = new Set<number>();
  for (const id of [...allTerminalIds(state), ...known]) {
    const n = terminalNumber(id);
    if (n !== null) used.add(n);
  }
  let n = 1;
  while (used.has(n)) n += 1;
  return `term-${n}`;
}

export function allTerminalIds(state: RightPanelState): string[] {
  return state.surfaces.flatMap((surface) =>
    surface.kind === "terminal" ? [...surface.terminalIds] : [],
  );
}

export const terminalSurfaceId = (terminalId: string) => `terminal:${terminalId}`;

export const activeSurface = (state: RightPanelState): Surface | undefined =>
  state.surfaces.find((surface) => surface.id === state.activeId);

/**
 * 关掉面板时不丢标签页,下次打开原样回来;最大化随之取消。
 * 打开时有标签页却没有当前页(比如刚补进来的服务端终端),就停在第一个。
 */
export const setOpen = (state: RightPanelState, open: boolean): RightPanelState =>
  open
    ? { ...state, open: true, activeId: state.activeId ?? state.surfaces[0]?.id ?? null }
    : { ...state, open: false, maximized: false };

export const toggleOpen = (state: RightPanelState): RightPanelState => setOpen(state, !state.open);

export const activate = (state: RightPanelState, id: string): RightPanelState =>
  state.surfaces.some((surface) => surface.id === id)
    ? { ...state, open: true, activeId: id }
    : state;

/** 新开一个终端标签页(总是新的一个)并切过去。 */
export function addTerminal(state: RightPanelState, terminalId: string): RightPanelState {
  const surface: Surface = {
    kind: "terminal",
    id: terminalSurfaceId(terminalId),
    terminalIds: [terminalId],
    activeTerminalId: terminalId,
    split: "horizontal",
  };
  return { ...state, open: true, activeId: surface.id, surfaces: [...state.surfaces, surface] };
}

/**
 * 把服务端还活着、但没有任何标签页的终端补成标签页(比如本地记录被清掉、在别的设备上开的),
 * 不改变面板开关和当前标签页。
 */
export function adoptTerminals(
  state: RightPanelState,
  terminalIds: ReadonlyArray<string>,
): RightPanelState {
  const have = new Set(allTerminalIds(state));
  const missing = terminalIds.filter((id) => !have.has(id));
  if (missing.length === 0) return state;
  const surfaces: Surface[] = missing.map((terminalId) => ({
    kind: "terminal",
    id: terminalSurfaceId(terminalId),
    terminalIds: [terminalId],
    activeTerminalId: terminalId,
    split: "horizontal",
  }));
  return { ...state, surfaces: [...state.surfaces, ...surfaces] };
}

/** 新开一个浏览器标签页(总是新的一个)并切过去;`url` 为空是新标签页。 */
export function addBrowser(
  state: RightPanelState,
  id: string,
  url: string,
  owner: BrowserOwner = "user",
): RightPanelState {
  const surface: Surface = { kind: "browser", id, url, owner };
  return { ...state, open: true, activeId: id, surfaces: [...state.surfaces, surface] };
}

/** 网页里导航了:记下新地址(没变就原样返回)。 */
export function setBrowserUrl(state: RightPanelState, id: string, url: string): RightPanelState {
  if (!state.surfaces.some((s) => s.id === id && s.kind === "browser" && s.url !== url))
    return state;
  return {
    ...state,
    surfaces: state.surfaces.map((surface) =>
      surface.id === id && surface.kind === "browser" ? { ...surface, url } : surface,
    ),
  };
}

/**
 * 把活着、但没有标签页的浏览器实例补成标签页(网页弹窗、agent 开的),不改变面板开关和当前标签页
 * (要切过去的由调用方另外 `activate`)。
 */
export function adoptBrowsers(
  state: RightPanelState,
  browsers: ReadonlyArray<{
    readonly surfaceId: string;
    readonly url: string;
    readonly owner?: BrowserOwner;
  }>,
): RightPanelState {
  const have = new Set(state.surfaces.map((surface) => surface.id));
  const missing = browsers.filter((browser) => !have.has(browser.surfaceId));
  if (missing.length === 0) return state;
  const surfaces: Surface[] = missing.map((browser) => ({
    kind: "browser",
    id: browser.surfaceId,
    url: browser.url,
    owner: browser.owner ?? "user",
  }));
  return { ...state, surfaces: [...state.surfaces, ...surfaces] };
}

/** 关掉这些标签页时要销毁的浏览器实例(标签页 id)。 */
export function browsersOf(state: RightPanelState, surfaceIds: ReadonlyArray<string>): string[] {
  const ids = new Set(surfaceIds);
  return state.surfaces.flatMap((surface) =>
    ids.has(surface.id) && surface.kind === "browser" ? [surface.id] : [],
  );
}

/** diff 只有一个标签页:已有就切过去并换成这个范围,没有就加在最后。 */
export function openDiff(state: RightPanelState, scope: DiffScope): RightPanelState {
  const exists = state.surfaces.some((surface) => surface.kind === "diff");
  const surfaces = exists
    ? state.surfaces.map((surface) => (surface.kind === "diff" ? { ...surface, scope } : surface))
    : [...state.surfaces, { kind: "diff" as const, id: "diff" as const, scope }];
  return { ...state, open: true, activeId: "diff", surfaces };
}

/** 源代码管理只有一个标签页:已有就切过去,没有就加在最后。 */
export function openGit(state: RightPanelState): RightPanelState {
  const exists = state.surfaces.some((surface) => surface.kind === "git");
  const surfaces: ReadonlyArray<Surface> = exists
    ? state.surfaces
    : [...state.surfaces, { kind: "git", id: "git" }];
  return { ...state, open: true, activeId: "git", surfaces };
}

/** 文件只有一个标签页(照 diff):已有就换成这个文件并切过去,没有就加在最后。 */
export function openFile(
  state: RightPanelState,
  target: { readonly path: string | null; readonly line: number | null },
  openedAt: number,
): RightPanelState {
  const surface: Surface = {
    kind: "file",
    id: "file",
    path: target.path,
    line: target.line,
    openedAt,
  };
  const exists = state.surfaces.some((candidate) => candidate.kind === "file");
  const surfaces = exists
    ? state.surfaces.map((candidate) => (candidate.kind === "file" ? surface : candidate))
    : [...state.surfaces, surface];
  return { ...state, open: true, activeId: "file", surfaces };
}

/** 文件标签页切到文件树(没有这个标签页就新开)。 */
export const openFileTree = (state: RightPanelState): RightPanelState =>
  openFile(state, { path: null, line: null }, 0);

export function setDiffScope(state: RightPanelState, scope: DiffScope): RightPanelState {
  return {
    ...state,
    surfaces: state.surfaces.map((surface) =>
      surface.kind === "diff" ? { ...surface, scope } : surface,
    ),
  };
}

/**
 * 关掉一些标签页。关的是当前页时,切到它原来位置上的下一个(没有就上一个);
 * 一个都不剩就把面板也关了(下次打开是"打开一个面板"的列表)。
 */
export function closeSurfaces(state: RightPanelState, ids: ReadonlyArray<string>): RightPanelState {
  const closing = new Set(ids);
  const surfaces = state.surfaces.filter((surface) => !closing.has(surface.id));
  if (surfaces.length === state.surfaces.length) return state;
  let activeId = state.activeId;
  if (activeId !== null && closing.has(activeId)) {
    const index = state.surfaces.findIndex((surface) => surface.id === activeId);
    const before = state.surfaces.slice(0, index).filter((surface) => !closing.has(surface.id));
    activeId = surfaces[Math.min(before.length, surfaces.length - 1)]?.id ?? null;
  }
  if (surfaces.length === 0) return { ...state, open: false, maximized: false, activeId, surfaces };
  return { ...state, activeId, surfaces };
}

/** 右键菜单里"关闭其他 / 关闭右侧 / 全部关闭"各自会关掉哪些。 */
export function closeTargets(
  state: RightPanelState,
  id: string,
  which: "others" | "right" | "all",
): string[] {
  const index = state.surfaces.findIndex((surface) => surface.id === id);
  if (index === -1) return [];
  return state.surfaces
    .filter((surface, i) =>
      which === "all" ? true : which === "others" ? surface.id !== id : i > index,
    )
    .map((surface) => surface.id);
}

/** 拖动排序:把 `fromId` 挪到 `toId` 的位置。 */
export function moveSurface(state: RightPanelState, fromId: string, toId: string): RightPanelState {
  const from = state.surfaces.findIndex((surface) => surface.id === fromId);
  const to = state.surfaces.findIndex((surface) => surface.id === toId);
  if (from === -1 || to === -1 || from === to) return state;
  const surfaces = [...state.surfaces];
  const [moved] = surfaces.splice(from, 1);
  surfaces.splice(to, 0, moved!);
  return { ...state, surfaces };
}

const updateTerminal = (
  state: RightPanelState,
  surfaceId: string,
  change: (surface: Extract<Surface, { kind: "terminal" }>) => Surface,
): RightPanelState => ({
  ...state,
  surfaces: state.surfaces.map((surface) =>
    surface.id === surfaceId && surface.kind === "terminal" ? change(surface) : surface,
  ),
});

/** 在这个终端标签页里再分出一格(满 4 格就不动),新的一格成为当前格。 */
export function splitTerminal(
  state: RightPanelState,
  surfaceId: string,
  terminalId: string,
  split: SplitDirection,
): RightPanelState {
  return updateTerminal(state, surfaceId, (surface) => {
    if (surface.terminalIds.length >= MAX_PANES_PER_TERMINAL_TAB) return surface;
    const at = surface.terminalIds.indexOf(surface.activeTerminalId) + 1;
    const terminalIds = [...surface.terminalIds];
    terminalIds.splice(at, 0, terminalId);
    return { ...surface, terminalIds, activeTerminalId: terminalId, split };
  });
}

export const focusPane = (
  state: RightPanelState,
  surfaceId: string,
  terminalId: string,
): RightPanelState =>
  updateTerminal(state, surfaceId, (surface) =>
    surface.terminalIds.includes(terminalId)
      ? { ...surface, activeTerminalId: terminalId }
      : surface,
  );

/**
 * 去掉一个终端(关掉一格,或它的进程退出了):焦点给同一标签页里后面那格,没有就前面那格;
 * 标签页的最后一格没了,标签页也关掉。
 */
export function removeTerminal(state: RightPanelState, terminalId: string): RightPanelState {
  const surface = state.surfaces.find(
    (candidate) => candidate.kind === "terminal" && candidate.terminalIds.includes(terminalId),
  );
  if (surface === undefined || surface.kind !== "terminal") return state;
  if (surface.terminalIds.length === 1) return closeSurfaces(state, [surface.id]);
  return updateTerminal(state, surface.id, (current) => {
    const index = current.terminalIds.indexOf(terminalId);
    const terminalIds = current.terminalIds.filter((id) => id !== terminalId);
    const activeTerminalId =
      current.activeTerminalId === terminalId
        ? terminalIds[Math.min(index, terminalIds.length - 1)]!
        : current.activeTerminalId;
    return { ...current, terminalIds, activeTerminalId };
  });
}

/** 关掉这些标签页时要结束的终端。 */
export function terminalsOf(state: RightPanelState, surfaceIds: ReadonlyArray<string>): string[] {
  const ids = new Set(surfaceIds);
  return state.surfaces.flatMap((surface) =>
    ids.has(surface.id) && surface.kind === "terminal" ? [...surface.terminalIds] : [],
  );
}

/** ⌘J:当前页是终端且面板开着就收起;否则打开面板,切到最后一个终端标签页,没有就新开一个。 */
export function toggleTerminal(state: RightPanelState, newTerminalId: string): RightPanelState {
  if (state.open && activeSurface(state)?.kind === "terminal") return setOpen(state, false);
  const terminal = [...state.surfaces].reverse().find((surface) => surface.kind === "terminal");
  return terminal === undefined ? addTerminal(state, newTerminalId) : activate(state, terminal.id);
}

// ---- 持久化 ----

const STORAGE_KEY = "zulv.right-panel";
/** 最多记这么多个线程(按最近改动),免得 localStorage 越积越多。 */
const MAX_REMEMBERED_THREADS = 50;

interface StoredEntry {
  readonly state: RightPanelState;
  readonly at: number;
}

const isString = (value: unknown): value is string => typeof value === "string";

function parseScope(value: unknown): DiffScope {
  if (typeof value === "object" && value !== null) {
    const scope = value as { kind?: unknown; runId?: unknown };
    if (scope.kind === "branch") return { kind: "branch" };
    if (scope.kind === "turn" && isString(scope.runId)) return { kind: "turn", runId: scope.runId };
  }
  return { kind: "latest" };
}

const BROWSER_SURFACE_ID = /^browser:[A-Za-z0-9_-]{1,32}$/;

/** 存下来的浏览器地址只认 http(s) 和空(新标签页),别的协议当作新标签页。 */
function parseBrowserUrl(value: unknown): string {
  if (!isString(value) || value.length > 8192) return "";
  return /^https?:\/\//i.test(value) ? value : "";
}

function parseSurface(value: unknown): Surface | null {
  if (typeof value !== "object" || value === null) return null;
  const raw = value as Record<string, unknown>;
  if (raw["kind"] === "browser") {
    if (!isString(raw["id"]) || !BROWSER_SURFACE_ID.test(raw["id"])) return null;
    return {
      kind: "browser",
      id: raw["id"],
      url: parseBrowserUrl(raw["url"]),
      owner: raw["owner"] === "agent" ? "agent" : "user",
    };
  }
  if (raw["kind"] === "git") return { kind: "git", id: "git" };
  if (raw["kind"] === "diff") return { kind: "diff", id: "diff", scope: parseScope(raw["scope"]) };
  if (raw["kind"] === "file") {
    const path = raw["path"];
    const line = raw["line"];
    if (path !== null && (!isString(path) || path === "" || path.length > 4096)) return null;
    return {
      kind: "file",
      id: "file",
      path,
      line:
        path !== null && typeof line === "number" && Number.isInteger(line) && line > 0
          ? line
          : null,
      openedAt: 0,
    };
  }
  if (raw["kind"] !== "terminal" || !isString(raw["id"]) || !Array.isArray(raw["terminalIds"]))
    return null;
  const terminalIds = raw["terminalIds"]
    .filter(isString)
    .filter((id) => /^[A-Za-z0-9_-]{1,64}$/.test(id))
    .slice(0, MAX_PANES_PER_TERMINAL_TAB);
  if (terminalIds.length === 0) return null;
  const active = isString(raw["activeTerminalId"]) ? raw["activeTerminalId"] : "";
  return {
    kind: "terminal",
    id: raw["id"],
    terminalIds,
    activeTerminalId: terminalIds.includes(active) ? active : terminalIds[0]!,
    split: raw["split"] === "vertical" ? "vertical" : "horizontal",
  };
}

/** 读回来的东西不可信(旧版本、手改过):逐项校验,认不出的丢掉。纯函数,方便测试。 */
export function parseRightPanelState(value: unknown): RightPanelState {
  if (typeof value !== "object" || value === null) return EMPTY_RIGHT_PANEL;
  const raw = value as Record<string, unknown>;
  const seen = new Set<string>();
  const surfaces = (Array.isArray(raw["surfaces"]) ? raw["surfaces"] : [])
    .map(parseSurface)
    .filter((surface): surface is Surface => {
      if (surface === null || seen.has(surface.id)) return false;
      seen.add(surface.id);
      return true;
    });
  const activeId = isString(raw["activeId"]) && seen.has(raw["activeId"]) ? raw["activeId"] : null;
  const open = raw["open"] === true;
  return { open, activeId, surfaces, maximized: open && raw["maximized"] === true };
}

function readAll(): Record<string, StoredEntry> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, StoredEntry>)
      : {};
  } catch {
    return {};
  }
}

export function loadRightPanel(threadId: string): RightPanelState {
  return parseRightPanelState(readAll()[threadId]?.state);
}

export function saveRightPanel(threadId: string, state: RightPanelState): void {
  const entries = readAll();
  if (state.surfaces.length === 0 && !state.open) delete entries[threadId];
  else entries[threadId] = { state, at: Date.now() };
  const kept = Object.entries(entries)
    .sort(([, a], [, b]) => (b.at ?? 0) - (a.at ?? 0))
    .slice(0, MAX_REMEMBERED_THREADS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // 存不下就算了:只是少了"刷新后标签页还在"
  }
}
