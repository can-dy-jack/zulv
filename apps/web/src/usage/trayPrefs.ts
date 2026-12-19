/**
 * 菜单栏余额浮层的“常用 Agent”偏好（存在同源 localStorage，主窗口与浮层共享）。
 * `null` 表示自动模式：按当前启用的轻量 Agent 顺序取前 DEFAULT_TRAY_AGENT_LIMIT 个；
 * 字符串数组表示用户手动勾选的清单（可为空数组）。
 */

export const TRAY_AGENTS_STORAGE_KEY = "zulv.tray.agents";
export const DEFAULT_TRAY_AGENT_LIMIT = 5;

export function parsePinnedTrayAgents(raw: string | null): readonly string[] | null {
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const item of parsed) {
      if (typeof item === "string" && item.trim() !== "" && !seen.has(item)) {
        seen.add(item);
        ids.push(item);
      }
    }
    return ids;
  } catch {
    return null;
  }
}

export function readPinnedTrayAgents(
  storage: Pick<Storage, "getItem"> | null = typeof localStorage === "undefined"
    ? null
    : localStorage,
): readonly string[] | null {
  if (storage === null) return null;
  try {
    return parsePinnedTrayAgents(storage.getItem(TRAY_AGENTS_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writePinnedTrayAgents(
  ids: readonly string[] | null,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = typeof localStorage === "undefined"
    ? null
    : localStorage,
): void {
  if (storage === null) return;
  try {
    if (ids === null) storage.removeItem(TRAY_AGENTS_STORAGE_KEY);
    else storage.setItem(TRAY_AGENTS_STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // 隐私模式或配额受限时忽略，不影响本次展示
  }
}

/** 计算当前菜单栏浮层里应当展示的轻量 Agent 列表（自动剔除已禁用/卸载的项）。 */
export function resolveVisibleTrayAgents(
  availableIds: readonly string[],
  pinnedIds: readonly string[] | null,
  limit = DEFAULT_TRAY_AGENT_LIMIT,
): readonly string[] {
  if (pinnedIds === null) return availableIds.slice(0, Math.max(0, limit));
  const available = new Set(availableIds);
  return pinnedIds.filter((id) => available.has(id));
}

/**
 * 勾选或取消勾选一个 Agent。
 * 若此前处于自动模式（pinnedIds === null），先以当前默认展示列表为基础再做增删，
 * 避免取消默认 5 个里的 1 个时反而把另外 4 个也丢掉。
 */
export function toggleTrayAgent(
  availableIds: readonly string[],
  pinnedIds: readonly string[] | null,
  agentId: string,
  limit = DEFAULT_TRAY_AGENT_LIMIT,
): readonly string[] {
  const base = resolveVisibleTrayAgents(availableIds, pinnedIds, limit);
  if (base.includes(agentId)) return base.filter((id) => id !== agentId);
  const next = new Set([...base, agentId]);
  // 按可用列表顺序排列，保持和设置页一致
  return availableIds.filter((id) => next.has(id));
}
