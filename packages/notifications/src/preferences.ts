import { createStore, type Store } from "@zulv/client-runtime/store";
import { NOTIFICATION_KINDS, type NotificationKind } from "./detector.ts";

export interface NotificationPreferences {
  /** 总开关;用户在设置里打开时才去申请系统权限,所以默认关。 */
  readonly enabled: boolean;
  readonly events: Readonly<Record<NotificationKind, boolean>>;
  /** 通知带系统默认提示音(关了就是静音通知)。 */
  readonly sound: boolean;
  /** 窗口在前台时不通知;关掉后窗口在前台也通知,但正在看的那个对话不通知。 */
  readonly onlyWhenUnfocused: boolean;
}

export const NOTIFICATION_PREFERENCES_KEY = "zulv.notifications";

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: false,
  events: { completed: true, failed: true, approval: true },
  sound: true,
  onlyWhenUnfocused: true,
};

const bool = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

/** 读到的任何东西 → 合法的偏好(缺的、类型不对的用默认值,多余的字段丢掉)。 */
export function normalizeNotificationPreferences(value: unknown): NotificationPreferences {
  const defaults = DEFAULT_NOTIFICATION_PREFERENCES;
  if (typeof value !== "object" || value === null) return defaults;
  const raw = value as Record<string, unknown>;
  const events = typeof raw["events"] === "object" && raw["events"] !== null ? raw["events"] : {};
  return {
    enabled: bool(raw["enabled"], defaults.enabled),
    events: Object.fromEntries(
      NOTIFICATION_KINDS.map((kind) => [
        kind,
        bool((events as Record<string, unknown>)[kind], defaults.events[kind]),
      ]),
    ) as Record<NotificationKind, boolean>,
    sound: bool(raw["sound"], defaults.sound),
    onlyWhenUnfocused: bool(raw["onlyWhenUnfocused"], defaults.onlyWhenUnfocused),
  };
}

export interface NotificationPreferencesController {
  readonly store: Store<NotificationPreferences>;
  setEnabled(enabled: boolean): void;
  setEvent(kind: NotificationKind, on: boolean): void;
  setSound(on: boolean): void;
  setOnlyWhenUnfocused(on: boolean): void;
}

/** 通知偏好:存在本机(每台设备自己决定要不要通知),和 `fontController` 一样框架无关。 */
export function createNotificationPreferences(env: {
  readonly storage: Pick<Storage, "getItem" | "setItem">;
}): NotificationPreferencesController {
  const load = (): NotificationPreferences => {
    try {
      const text = env.storage.getItem(NOTIFICATION_PREFERENCES_KEY);
      return text === null
        ? DEFAULT_NOTIFICATION_PREFERENCES
        : normalizeNotificationPreferences(JSON.parse(text));
    } catch {
      return DEFAULT_NOTIFICATION_PREFERENCES;
    }
  };
  const store = createStore<NotificationPreferences>(load());
  const update = (change: (current: NotificationPreferences) => NotificationPreferences) => {
    store.setState(change);
    try {
      env.storage.setItem(NOTIFICATION_PREFERENCES_KEY, JSON.stringify(store.getState()));
    } catch {
      // 存不下(隐私模式、配额)就只在本次页面里生效
    }
  };
  return {
    store,
    setEnabled: (enabled) => update((current) => ({ ...current, enabled })),
    setEvent: (kind, on) =>
      update((current) => ({ ...current, events: { ...current.events, [kind]: on } })),
    setSound: (sound) => update((current) => ({ ...current, sound })),
    setOnlyWhenUnfocused: (onlyWhenUnfocused) =>
      update((current) => ({ ...current, onlyWhenUnfocused })),
  };
}
