import { describe, expect, it } from "vite-plus/test";
import type { QuotaPty, SpawnQuotaPty } from "./devin.ts";
import {
  createFactoryQuotaProbe,
  factoryQuotaFromReport,
  isFactoryTarget,
  parseFactoryDoctor,
  parseFactoryLimits,
  resolveFactoryCli,
} from "./factory.ts";

const PANEL = `\u001b[2K
╭──────────────────────────────────────────────────────────────────────────────╮
│ Usage & Limits                                                               │
│                                                                              │
│ ◉ Standard | ○ Droid Core | ○ Extra Usage                                    │
│ 5-hour   35%                                                      ↻ 2h 5min  │
│ ████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│ Weekly   0%                                                Use Droid to start │
│ ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│                                                                              │
│ Monthly  10%                                                       ↻ 22 days │
│ ████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│ ──────────────────────────────────────────────────────────────────────────── │
│ When limit is reached                                                        │
│ > Switch to Droid Core                                                       │
╰─ ───Configure Extra Usage on the billing page ($12.50 remaining)─────────────╯
  ↑↓ navigate   Enter select   Tab switch tab   Esc close
`;

const PANEL_CORE = `\u001b[2K
╭──────────────────────────────────────────────────────────────────────────────╮
│ Usage & Limits                                                               │
│                                                                              │
│ ○ Standard | ◉ Droid Core | ○ Extra Usage                                    │
│ 5-hour   12%                                                      ↻ 1h 30min │
│ ███░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│ Weekly   20%                                                       ↻ 5 days  │
│ █████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│                                                                              │
│ Monthly  8%                                                       ↻ 20 days  │
│ ██░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
╰─ ───Configure Extra Usage on the billing page ($12.50 remaining)─────────────╯
  ↑↓ navigate   Enter select   Tab switch tab   Esc close
`;

const PANEL_EXTRA = `
╭──────────────────────────────────────────────────────────────────────────────╮
│ Usage & Limits                                                               │
│ ○ Standard | ○ Droid Core | ◉ Extra Usage                                    │
│ Balance                                                                      │
│ $12.50 remaining                                                             │
╰─ ───Configure Extra Usage on the billing page ($12.50 remaining)─────────────╯
`;

const READY_SCREEN = 'Skills (50) ✓  MCPs (0) ✗\n╭──╮\n│ > Try "How" │\n╰──╯\n? for help\n';
const TRUST_SCREEN =
  "│ Trust this folder? │\n> 1. Trust this folder\n  2. Exit without trusting\nEnter to confirm · Esc to exit\n";
const IDE_SCREEN =
  "│ VSCode Extension Available │\nWould you like to install the Factory VSCode extension?\n> Yes, install extension\n  No, skip for now\nPress Y/N, arrow keys to navigate, Enter to confirm, Esc to skip\n";

interface FakeOptions {
  /** 刚启动时屏幕上先画什么。 */
  readonly boot: string;
  /** 收到 Esc(跳过弹窗)后画什么。 */
  readonly afterEsc?: string;
  /** 输入 `/limits` + 回车后画什么。 */
  readonly onLimits?: string;
  /** 在 `/limits` 面板里按 Tab 后画什么。 */
  readonly onTab?: string;
}

function fakeTui({ boot, afterEsc, onLimits, onTab }: FakeOptions): {
  spawnPty: SpawnQuotaPty;
  writes: string[];
  spawned: Array<{ file: string; args: ReadonlyArray<string>; cwd: string }>;
} {
  const writes: string[] = [];
  const spawned: Array<{ file: string; args: ReadonlyArray<string>; cwd: string }> = [];
  const spawnPty: SpawnQuotaPty = (file, args, options) => {
    spawned.push({ file, args, cwd: options.cwd });
    const dataListeners: Array<(data: string) => void> = [];
    const exitListeners: Array<(code: number) => void> = [];
    const emit = (text: string) => {
      for (const listener of dataListeners) listener(text);
    };
    let typed = "";
    let triggered = false;
    let tabbed = false;
    const pty: QuotaPty = {
      onData: (listener) => void dataListeners.push(listener),
      onExit: (listener) => void exitListeners.push(listener),
      write(data) {
        writes.push(data);
        if (data === "\u001b" && afterEsc !== undefined) setTimeout(() => emit(afterEsc), 5);
        typed += data;
        if (!triggered && typed.includes("/limits\r") && onLimits !== undefined) {
          triggered = true;
          setTimeout(() => emit(onLimits), 10);
        }
        if (triggered && !tabbed && data === "\t" && onTab !== undefined) {
          tabbed = true;
          setTimeout(() => emit(onTab), 10);
        }
      },
      kill() {
        for (const listener of exitListeners) listener(0);
      },
    };
    setTimeout(() => emit(boot), 5);
    return pty;
  };
  return { spawnPty, writes, spawned };
}

const target = { agentId: "factory-droid", provider: "factory-droid", command: ["droid"] };
const loggedIn = async () => ({ state: "in" as const });
const fast = { quietMs: 30, cwd: "/tmp/zulv-droid-usage-test" };

describe("isFactoryTarget / resolveFactoryCli", () => {
  it("matches droid binaries, the registry id and npx launches", () => {
    expect(isFactoryTarget(target)).toBe(true);
    expect(
      isFactoryTarget({ agentId: "x", provider: "custom", command: ["/opt/bin/droid", "exec"] }),
    ).toBe(true);
    expect(
      isFactoryTarget({
        agentId: "x",
        provider: "custom",
        command: ["npx", "droid@1.33.0", "exec", "--output-format", "acp-daemon"],
      }),
    ).toBe(true);
    expect(
      isFactoryTarget({ agentId: "x", provider: "custom", command: ["node", "other.js"] }),
    ).toBe(false);
    expect(isFactoryTarget({ agentId: "x", provider: "codex", command: ["codex"] })).toBe(false);
  });

  it("uses the droid binary itself and falls back to PATH for launchers", () => {
    expect(resolveFactoryCli(["/opt/bin/droid", "exec"])).toBe("/opt/bin/droid");
    expect(resolveFactoryCli(["npx", "droid@1.33.0"])).toBe("droid");
  });
});

describe("parseFactoryLimits", () => {
  it("reads the three windows, reset countdowns and the extra usage balance", () => {
    expect(parseFactoryLimits(PANEL)).toEqual({
      kind: "ok",
      fiveHour: { usedPercent: 35, resetMins: 2 * 60 + 5 },
      weekly: { usedPercent: 0, resetMins: null },
      monthly: { usedPercent: 10, resetMins: 22 * 24 * 60 },
      droidCore: null,
      extraBalanceUsd: 12.5,
    });
  });

  it("parses both Standard and Droid Core tabs and ignores the Extra Usage tab", () => {
    expect(parseFactoryLimits(`${PANEL}\n${PANEL_CORE}\n${PANEL_EXTRA}`)).toEqual({
      kind: "ok",
      fiveHour: { usedPercent: 35, resetMins: 2 * 60 + 5 },
      weekly: { usedPercent: 0, resetMins: null },
      monthly: { usedPercent: 10, resetMins: 22 * 24 * 60 },
      droidCore: {
        fiveHour: { usedPercent: 12, resetMins: 90 },
        weekly: { usedPercent: 20, resetMins: 5 * 24 * 60 },
        monthly: { usedPercent: 8, resetMins: 20 * 24 * 60 },
      },
      extraBalanceUsd: 12.5,
    });
  });

  it("parses droid 1.x Rate limits panels where percentages are remaining ('left')", () => {
    const v1Standard = `
╭────────────────────────────────────────────────────────╮
│ Rate limits                                            │
│ ◉ Standard | ○ Droid Core | ○ Extra Usage              │
│ 5-hour   99% left                           ↻ 4h 56min │
│ Weekly   53% left                             ↻ 2 days │
│ Monthly  77% left                            ↻ 17 days │
│ Configure Extra Usage on the billing page ($0.00 left) │
╰────────────────────────────────────────────────────────╯
`;
    const v1Core = `
╭────────────────────────────────────────────────────────╮
│ Rate limits                                            │
│ ○ Standard | ◉ Droid Core | ○ Extra Usage              │
│ 5-hour   100% left                  Use Droid to start │
│ Weekly   100% left                  Use Droid to start │
│ Monthly  100% left                  Use Droid to start │
│ Configure Extra Usage on the billing page ($0.00 left) │
╰────────────────────────────────────────────────────────╯
`;
    expect(parseFactoryLimits(`${v1Standard}\n${v1Core}`)).toEqual({
      kind: "ok",
      fiveHour: { usedPercent: 1, resetMins: 4 * 60 + 56 },
      weekly: { usedPercent: 47, resetMins: 2 * 24 * 60 },
      monthly: { usedPercent: 23, resetMins: 17 * 24 * 60 },
      droidCore: {
        fiveHour: { usedPercent: 0, resetMins: null },
        weekly: { usedPercent: 0, resetMins: null },
        monthly: { usedPercent: 0, resetMins: null },
      },
      extraBalanceUsd: 0,
    });
  });

  it("handles singular days, minutes only and a missing balance", () => {
    const report = parseFactoryLimits(`
│ Usage & Limits │
│ 5-hour   100%   ↻ 45min │
│ Weekly   80%    ↻ 1 day │
`);
    expect(report).toMatchObject({
      kind: "ok",
      fiveHour: { usedPercent: 100, resetMins: 45 },
      weekly: { usedPercent: 80, resetMins: 1440 },
      monthly: null,
      extraBalanceUsd: null,
    });
  });

  it("ignores stale frames before the last panel header", () => {
    const report = parseFactoryLimits(`${PANEL}\n│ Usage & Limits │\n│ Weekly   7%   ↻ 3 days │\n`);
    expect(report).toMatchObject({ fiveHour: null, weekly: { usedPercent: 7 } });
  });

  it("does not mistake prose mentioning a bucket for a window row", () => {
    expect(
      parseFactoryLimits(
        "You are using Standard Usage, but Weekly usage is at 95%.\n│ Usage & Limits │\n",
      ),
    ).toBeNull();
  });

  it("detects fetch failures and empty data", () => {
    expect(
      parseFactoryLimits(
        "Unable to fetch credit limits. Please try again or visit https://app.factory.ai/settings/usage",
      ),
    ).toMatchObject({ kind: "error" });
    expect(parseFactoryLimits("│ Usage & Limits │\nNo usage data available.\n")).toMatchObject({
      kind: "noData",
    });
    expect(parseFactoryLimits("random terminal noise")).toBeNull();
  });
});

describe("factoryQuotaFromReport", () => {
  it("puts 5-hour / weekly in primary / secondary, monthly in extra, and balance in credits", () => {
    const now = Date.UTC(2026, 11, 14, 8, 0, 0);
    const snap = factoryQuotaFromReport(
      "factory-droid",
      "factory-droid",
      parseFactoryLimits(PANEL)!,
      now,
    );
    expect(snap).toEqual({
      agentId: "factory-droid",
      provider: "factory-droid",
      checkedAt: now,
      status: "ok",
      accountType: "subscription",
      primary: {
        id: "factoryFiveHour",
        usedPercent: 35,
        windowDurationMins: 300,
        resetsAt: Math.floor((now + 125 * 60_000) / 1000),
      },
      secondary: {
        id: "factoryWeekly",
        usedPercent: 0,
        windowDurationMins: 10_080,
        resetsAt: null,
      },
      extra: [
        {
          id: "factoryMonthly",
          usedPercent: 10,
          windowDurationMins: 43_200,
          resetsAt: Math.floor((now + 22 * 24 * 60 * 60_000) / 1000),
        },
      ],
      workspace: { name: null, url: "https://app.factory.ai/settings/usage" },
      credits: { hasCredits: true, unlimited: false, balance: "$12.50", kind: "money" },
    });
  });

  it("maps error and noData reports to non-ok snapshots", () => {
    const now = 1;
    const error = factoryQuotaFromReport(
      "a",
      "p",
      {
        kind: "error",
        fiveHour: null,
        weekly: null,
        monthly: null,
        droidCore: null,
        extraBalanceUsd: null,
      },
      now,
    );
    expect(error.status).toBe("error");
    const noData = factoryQuotaFromReport(
      "a",
      "p",
      {
        kind: "noData",
        fiveHour: null,
        weekly: null,
        monthly: null,
        droidCore: null,
        extraBalanceUsd: null,
      },
      now,
    );
    expect(noData.status).toBe("unsupported");
  });

  it("includes Droid Core windows after Standard windows in extra", () => {
    const now = Date.UTC(2026, 11, 14, 8, 0, 0);
    const snap = factoryQuotaFromReport(
      "factory-droid",
      "factory-droid",
      parseFactoryLimits(`${PANEL}\n${PANEL_CORE}`)!,
      now,
    );
    expect(snap.primary?.id).toBe("factoryFiveHour");
    expect(snap.secondary?.id).toBe("factoryWeekly");
    expect(snap.extra?.map((win) => [win.id, win.usedPercent])).toEqual([
      ["factoryMonthly", 10],
      ["factoryCoreFiveHour", 12],
      ["factoryCoreWeekly", 20],
      ["factoryCoreMonthly", 8],
    ]);
  });
});

describe("parseFactoryDoctor", () => {
  const doctor = (status: string, detail: string) =>
    JSON.stringify({ ok: true, results: [{ id: "auth.verify", status, detail }] });

  it("reads the auth.verify verdict", () => {
    expect(parseFactoryDoctor(doctor("pass", "authenticated as k***@gmail.com"))).toEqual({
      state: "in",
    });
    expect(
      parseFactoryDoctor(doctor("warn", "no usable credentials found (not logged in)")),
    ).toEqual({ state: "out" });
    expect(parseFactoryDoctor(doctor("fail", "network unreachable"))).toEqual({ state: "unknown" });
    expect(parseFactoryDoctor("not json")).toEqual({ state: "unknown" });
  });
});

describe("createFactoryQuotaProbe", () => {
  it("is a heavy terminalScreen probe", () => {
    const probe = createFactoryQuotaProbe({ spawnPty: fakeTui({ boot: "" }).spawnPty });
    expect(probe.heavy).toEqual({ method: "terminalScreen", cacheMs: 5 * 60_000 });
    expect(probe.matches(target)).toBe(true);
  });

  it("does not start the TUI when droid is logged out", async () => {
    const { spawnPty, spawned } = fakeTui({ boot: READY_SCREEN });
    const probe = createFactoryQuotaProbe({
      spawnPty,
      ...fast,
      checkAuth: async () => ({ state: "out" }),
    });
    expect((await probe.probe(target)).status).toBe("unauthenticated");
    expect(spawned).toHaveLength(0);
  });

  it("skips the login check when an API key is configured", async () => {
    const { spawnPty } = fakeTui({ boot: READY_SCREEN, onLimits: PANEL, onTab: PANEL_CORE });
    let checked = false;
    const probe = createFactoryQuotaProbe({
      spawnPty,
      ...fast,
      checkAuth: async () => {
        checked = true;
        return { state: "out" };
      },
    });
    const snap = await probe.probe({ ...target, env: { FACTORY_API_KEY: "fk-test" } });
    expect(checked).toBe(false);
    expect(snap.status).toBe("ok");
  });

  it("drives the TUI: waits for the prompt, types /limits, tabs to Droid Core, then sends Esc / Ctrl-C", async () => {
    const { spawnPty, writes, spawned } = fakeTui({
      boot: READY_SCREEN,
      onLimits: PANEL,
      onTab: PANEL_CORE,
    });
    const probe = createFactoryQuotaProbe({ spawnPty, ...fast, checkAuth: loggedIn });
    const snap = await probe.probe(target);
    expect(snap.status).toBe("ok");
    expect(snap.primary?.usedPercent).toBe(35);
    expect(snap.secondary?.usedPercent).toBe(0);
    expect(snap.extra?.map((win) => [win.id, win.usedPercent])).toEqual([
      ["factoryMonthly", 10],
      ["factoryCoreFiveHour", 12],
      ["factoryCoreWeekly", 20],
      ["factoryCoreMonthly", 8],
    ]);
    expect(snap.credits?.balance).toBe("$12.50");
    expect(spawned[0]).toMatchObject({ file: "droid", args: [], cwd: fast.cwd });
    expect(writes).toEqual(["/limits", "\r", "\t", "\u001b", "\u0003"]);
  });

  it("dismisses the VSCode extension prompt with Esc instead of accepting it", async () => {
    const { spawnPty, writes } = fakeTui({
      boot: IDE_SCREEN,
      afterEsc: READY_SCREEN,
      onLimits: PANEL,
      onTab: PANEL_CORE,
    });
    const probe = createFactoryQuotaProbe({ spawnPty, ...fast, checkAuth: loggedIn });
    const snap = await probe.probe(target);
    expect(snap.status).toBe("ok");
    // 第一个按键是 Esc;回车只出现在 /limits 之后
    expect(writes[0]).toBe("\u001b");
    expect(writes.indexOf("\r")).toBeGreaterThan(writes.indexOf("/limits"));
    expect(writes.filter((data) => data === "\r")).toHaveLength(1);
  });

  it("never presses Enter on the trust prompt and tells the user how to fix it", async () => {
    const { spawnPty, writes } = fakeTui({ boot: TRUST_SCREEN });
    const probe = createFactoryQuotaProbe({ spawnPty, ...fast, checkAuth: loggedIn });
    const snap = await probe.probe(target);
    expect(snap.status).toBe("error");
    expect(snap.message).toContain(fast.cwd);
    expect(snap.message).toContain("Trust this folder");
    expect(writes).not.toContain("\r");
    expect(writes).not.toContain("/limits");
  });

  it("reports unauthenticated when the TUI shows the login flow", async () => {
    const { spawnPty, writes } = fakeTui({
      boot: "Factory CLI Authentication\nPlease complete authentication in your browser to continue.\n",
    });
    const probe = createFactoryQuotaProbe({ spawnPty, ...fast, checkAuth: loggedIn });
    expect((await probe.probe(target)).status).toBe("unauthenticated");
    expect(writes).not.toContain("\r");
  });

  it("reports unsupported when the panel cannot be read, error when droid never gets ready", async () => {
    const unreadable = fakeTui({
      boot: READY_SCREEN,
      onLimits: "Usage & Limits\nNo usage data available.\nEsc close\n",
    });
    const noData = await createFactoryQuotaProbe({
      spawnPty: unreadable.spawnPty,
      ...fast,
      checkAuth: loggedIn,
    }).probe(target);
    expect(noData.status).toBe("unsupported");

    const silent = fakeTui({ boot: "Checking authentication...\n" });
    const timedOut = await createFactoryQuotaProbe({
      spawnPty: silent.spawnPty,
      ...fast,
      timeoutMs: 300,
      checkAuth: loggedIn,
    }).probe(target);
    expect(timedOut.status).toBe("error");
    expect(timedOut.message).toContain("300ms");
    expect(silent.writes).not.toContain("/limits");
  });

  it("turns a spawn failure into an error snapshot", async () => {
    const probe = createFactoryQuotaProbe({
      spawnPty: () => {
        throw new Error("File not found: droid");
      },
      ...fast,
      checkAuth: loggedIn,
    });
    const snap = await probe.probe(target);
    expect(snap.status).toBe("error");
    expect(snap.message).toContain("droid");
  });
});
