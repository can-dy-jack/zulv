import type { Run, ShellStreamItem } from "@zulv/contracts";
import { createStore } from "@zulv/client-runtime/store";
import { describe, expect, it } from "vite-plus/test";
import { createNotifier, sendTestNotification } from "./notifier.ts";
import {
  notificationSupport,
  requestNotificationPermission,
  type NotificationCtor,
  type NotificationEnv,
  type NotificationLike,
} from "./permission.ts";
import { DEFAULT_NOTIFICATION_PREFERENCES, type NotificationPreferences } from "./preferences.ts";
import { startNotifications } from "./service.ts";

interface Shown {
  readonly title: string;
  readonly options: NotificationOptions | undefined;
  readonly instance: NotificationLike & { closed: boolean };
}

function fakeEnv(
  permission: NotificationPermission,
  extra: Partial<NotificationEnv> = {},
): { env: NotificationEnv; shown: Shown[]; focused: { count: number } } {
  const shown: Shown[] = [];
  const focused = { count: 0 };
  const Fake = class {
    static permission = permission;
    static requestPermission = () => {
      Fake.permission = "granted";
      return Promise.resolve("granted" as NotificationPermission);
    };
    onclick: (() => void) | null = null;
    closed = false;
    constructor(title: string, options?: NotificationOptions) {
      shown.push({ title, options, instance: this });
    }
    close() {
      this.closed = true;
    }
  };
  return {
    env: {
      Notification: Fake as unknown as NotificationCtor,
      isSecureContext: true,
      focusWindow: () => void (focused.count += 1),
      ...extra,
    },
    shown,
    focused,
  };
}

const prefs = (overrides: Partial<NotificationPreferences> = {}): NotificationPreferences => ({
  ...DEFAULT_NOTIFICATION_PREFERENCES,
  enabled: true,
  ...overrides,
});
const content = { title: "T", body: "B" };
const event = { kind: "completed", threadId: "t1", runId: "r1" } as const;
const away = { focused: false, viewingThreadId: null };

describe("notificationSupport", () => {
  it("distinguishes unsupported, insecure and the permission states", () => {
    expect(notificationSupport({ Notification: undefined, isSecureContext: true })).toBe(
      "unsupported",
    );
    expect(notificationSupport({ ...fakeEnv("granted").env, isSecureContext: false })).toBe(
      "insecure",
    );
    expect(notificationSupport(fakeEnv("denied").env)).toBe("denied");
    expect(notificationSupport(fakeEnv("default").env)).toBe("default");
  });

  it("requests permission only where it can work", async () => {
    const { env } = fakeEnv("default");
    expect(await requestNotificationPermission(env)).toBe("granted");
    expect(await requestNotificationPermission({ ...env, isSecureContext: false })).toBe(
      "insecure",
    );
  });
});

describe("createNotifier", () => {
  it("shows a tagged notification, silent only when sound is off, and opens the thread on click", () => {
    const { env, shown, focused } = fakeEnv("granted");
    const opened: string[] = [];
    let current = prefs();
    const notifier = createNotifier({
      env,
      getPreferences: () => current,
      getContext: () => away,
      describe: () => content,
      open: (id) => opened.push(id),
    });
    expect(notifier.notify(event)).toBe(true);
    expect(shown[0]?.options).toMatchObject({ body: "B", tag: "zulv:completed:r1", silent: false });
    shown[0]!.instance.onclick!();
    expect(opened).toEqual(["t1"]);
    expect(focused.count).toBe(1);
    expect(shown[0]!.instance.closed).toBe(true);
    current = prefs({ sound: false });
    notifier.notify(event);
    expect(shown[1]?.options?.silent).toBe(true);
  });

  it("does nothing without permission or when the policy says no", () => {
    const denied = fakeEnv("denied");
    const options = {
      getContext: () => away,
      describe: () => content,
      open: () => {},
    };
    expect(
      createNotifier({ ...options, env: denied.env, getPreferences: () => prefs() }).notify(event),
    ).toBe(false);
    const granted = fakeEnv("granted");
    expect(
      createNotifier({
        ...options,
        env: granted.env,
        getPreferences: () => prefs({ enabled: false }),
      }).notify(event),
    ).toBe(false);
    expect(granted.shown).toHaveLength(0);
  });
});

describe("in-page sound", () => {
  it("plays its own chime per kind, keeps the system notification silent, and respects the switch", () => {
    const played: string[] = [];
    const { env, shown } = fakeEnv("granted", { playSound: (kind) => void played.push(kind) });
    let current = prefs();
    const notifier = createNotifier({
      env,
      getPreferences: () => current,
      getContext: () => away,
      describe: () => content,
      open: () => {},
    });
    notifier.notify(event);
    notifier.notify({ kind: "approval", threadId: "t1", runId: "r2" });
    expect(played).toEqual(["completed", "approval"]);
    expect(shown.map((item) => item.options?.silent)).toEqual([true, true]);
    current = prefs({ sound: false });
    notifier.notify({ kind: "completed", threadId: "t1", runId: "r3" });
    expect(played).toHaveLength(2);
  });

  it("still sounds when the system notification cannot be shown, but not when the policy says no", () => {
    const played: string[] = [];
    const denied = fakeEnv("denied", { playSound: (kind) => void played.push(kind) });
    const options = { getContext: () => away, describe: () => content, open: () => {} };
    expect(
      createNotifier({ ...options, env: denied.env, getPreferences: () => prefs() }).notify(event),
    ).toBe(false);
    expect(played).toEqual(["completed"]);
    createNotifier({
      ...options,
      env: denied.env,
      getPreferences: () => prefs({ enabled: false }),
    }).notify(event);
    expect(played).toEqual(["completed"]);
  });
});

describe("sendTestNotification", () => {
  it("ignores the master switch but needs permission", () => {
    const granted = fakeEnv("granted");
    expect(sendTestNotification(granted.env, prefs({ enabled: false }), content)).toBe(true);
    expect(granted.shown[0]?.options?.tag).toBe("zulv:test");
    expect(sendTestNotification(fakeEnv("default").env, prefs(), content)).toBe(false);
  });
  it("plays the chime when sound is on", () => {
    const played: string[] = [];
    const { env } = fakeEnv("granted", { playSound: (kind) => void played.push(kind) });
    sendTestNotification(env, prefs(), content);
    sendTestNotification(env, prefs({ sound: false }), content);
    expect(played).toEqual(["completed"]);
  });
});

describe("startNotifications", () => {
  it("turns shell items into notifications until stopped", () => {
    const { env, shown } = fakeEnv("granted");
    let listener: ((item: ShellStreamItem) => void) | undefined;
    const stop = startNotifications({
      env,
      shell: {
        subscribeItems: (next) => {
          listener = next;
          return () => (listener = undefined);
        },
      },
      preferences: createStore(prefs()),
      getContext: () => away,
      describe: () => content,
      open: () => {},
    });
    const run: Run = {
      id: "r1",
      threadId: "t1",
      ordinal: 1,
      status: "completed",
      userItemId: "u",
      stopRequested: false,
      startedAt: null,
      completedAt: null,
      error: null,
    };
    listener!({
      kind: "event",
      sequence: 1,
      event: {
        type: "run.updated",
        threadId: "t1",
        occurredAt: new Date().toISOString(),
        payload: run,
      },
    });
    expect(shown).toHaveLength(1);
    stop();
    expect(listener).toBeUndefined();
  });
});
