export type SettingsPageId =
  | "appearance"
  | "shortcuts"
  | "language"
  | "notifications"
  | "browser"
  | "storage"
  | "devices"
  | "agents"
  | "plugins"
  | "projects"
  | "threads"
  | "worktrees"
  | "openSource"
  | "effortLab"
  | "codeIcons"
  | "markdownPreview";

export const OPEN_SETTINGS_EVENT = "zulv:open-settings";

let pendingWorktreeProjectId: string | null = null;

/** 从任何地方打开设置并跳到某一页(由 App 里的监听处理)。 */
export const openSettings = (page: SettingsPageId): void => {
  window.dispatchEvent(new CustomEvent<SettingsPageId>(OPEN_SETTINGS_EVENT, { detail: page }));
};

/** 跳转到设置 → Worktree，并自动展开对应项目的配置。 */
export const openWorktreeSettings = (projectId: string): void => {
  pendingWorktreeProjectId = projectId;
  openSettings("worktrees");
};

/** 读取并清空待展开的项目 id（WorktreesPage 挂载或切回时消费）。 */
export const consumePendingWorktreeProject = (): string | null => {
  const next = pendingWorktreeProjectId;
  pendingWorktreeProjectId = null;
  return next;
};

export const CLOSE_SETTINGS_EVENT = "zulv:close-settings";

/** 从设置页里跳到别处(比如开新线程)之前先把设置关掉(由 App 里的监听处理)。 */
export const closeSettings = (): void => {
  window.dispatchEvent(new Event(CLOSE_SETTINGS_EVENT));
};
