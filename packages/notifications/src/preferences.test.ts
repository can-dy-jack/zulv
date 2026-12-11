import { describe, expect, it } from "vite-plus/test";
import {
  createNotificationPreferences,
  DEFAULT_NOTIFICATION_PREFERENCES,
  normalizeNotificationPreferences,
  NOTIFICATION_PREFERENCES_KEY,
} from "./preferences.ts";

const memory = (initial?: string) => {
  const data = new Map<string, string>();
  if (initial !== undefined) data.set(NOTIFICATION_PREFERENCES_KEY, initial);
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
};

describe("normalizeNotificationPreferences", () => {
  it("falls back to defaults for junk and fills in missing fields", () => {
    expect(normalizeNotificationPreferences(null)).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(normalizeNotificationPreferences("x")).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    expect(
      normalizeNotificationPreferences({
        enabled: true,
        events: { failed: false, completed: 1 },
        extra: 1,
      }),
    ).toEqual({
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      enabled: true,
      events: { completed: true, failed: false, approval: true },
    });
  });
});

describe("createNotificationPreferences", () => {
  it("loads, updates and persists", () => {
    const storage = memory(JSON.stringify({ sound: false }));
    const controller = createNotificationPreferences({ storage });
    expect(controller.store.getState().sound).toBe(false);
    controller.setEnabled(true);
    controller.setEvent("approval", false);
    controller.setOnlyWhenUnfocused(false);
    const saved = JSON.parse(storage.data.get(NOTIFICATION_PREFERENCES_KEY)!);
    expect(saved).toMatchObject({
      enabled: true,
      sound: false,
      onlyWhenUnfocused: false,
      events: { approval: false, completed: true },
    });
  });

  it("survives unreadable or unwritable storage", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    const controller = createNotificationPreferences({ storage: broken });
    expect(controller.store.getState()).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
    controller.setSound(false);
    expect(controller.store.getState().sound).toBe(false);
  });

  it("falls back to defaults for invalid JSON", () => {
    const controller = createNotificationPreferences({ storage: memory("{") });
    expect(controller.store.getState()).toEqual(DEFAULT_NOTIFICATION_PREFERENCES);
  });
});
