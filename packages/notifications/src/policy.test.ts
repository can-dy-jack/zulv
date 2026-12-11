import { describe, expect, it } from "vite-plus/test";
import type { NotificationEvent } from "./detector.ts";
import { shouldNotify } from "./policy.ts";
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from "./preferences.ts";

const on: NotificationPreferences = { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: true };
const event: NotificationEvent = { kind: "completed", threadId: "t1", runId: "r1" };
const away = { focused: false, viewingThreadId: null };

describe("shouldNotify", () => {
  it("needs the master switch and the event switch", () => {
    expect(shouldNotify(DEFAULT_NOTIFICATION_PREFERENCES, event, away)).toBe(false);
    expect(shouldNotify(on, event, away)).toBe(true);
    expect(shouldNotify({ ...on, events: { ...on.events, completed: false } }, event, away)).toBe(
      false,
    );
    expect(
      shouldNotify(
        { ...on, events: { ...on.events, completed: false } },
        { ...event, kind: "failed" },
        away,
      ),
    ).toBe(true);
  });

  it("is silent while the window is focused when onlyWhenUnfocused is on", () => {
    expect(shouldNotify(on, event, { focused: true, viewingThreadId: "t2" })).toBe(false);
  });

  it("notifies about other threads while focused when onlyWhenUnfocused is off", () => {
    const loud = { ...on, onlyWhenUnfocused: false };
    expect(shouldNotify(loud, event, { focused: true, viewingThreadId: "t2" })).toBe(true);
    expect(shouldNotify(loud, event, { focused: true, viewingThreadId: "t1" })).toBe(false);
    expect(shouldNotify(loud, event, { focused: false, viewingThreadId: "t1" })).toBe(true);
  });
});
