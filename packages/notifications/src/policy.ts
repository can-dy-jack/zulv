import type { NotificationEvent } from "./detector.ts";
import type { NotificationPreferences } from "./preferences.ts";

export interface NotificationContext {
  /** 窗口在前台(可见且有焦点)。 */
  readonly focused: boolean;
  /** 正在看的对话。 */
  readonly viewingThreadId: string | null;
}

/** 这个事件现在该不该弹通知:总开关 → 事件开关 → 前台规则。 */
export function shouldNotify(
  preferences: NotificationPreferences,
  event: NotificationEvent,
  context: NotificationContext,
): boolean {
  if (!preferences.enabled || !preferences.events[event.kind]) return false;
  if (!context.focused) return true;
  return !preferences.onlyWhenUnfocused && context.viewingThreadId !== event.threadId;
}
