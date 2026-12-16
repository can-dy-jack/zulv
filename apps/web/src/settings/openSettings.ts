export type SettingsPageId =
  | "appearance"
  | "shortcuts"
  | "language"
  | "notifications"
  | "browser"
  | "devices"
  | "agents"
  | "projects"
  | "threads"
  | "worktrees"
  | "openSource"
  | "effortLab"
  | "codeIcons"
  | "markdownPreview";

export const OPEN_SETTINGS_EVENT = "zulv:open-settings";

/** 从任何地方打开设置并跳到某一页(由 App 里的监听处理)。 */
export const openSettings = (page: SettingsPageId): void => {
  window.dispatchEvent(new CustomEvent<SettingsPageId>(OPEN_SETTINGS_EVENT, { detail: page }));
};
