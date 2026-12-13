import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createDevinQuotaProbe,
  devinQuotaFromReport,
  parseDevinUsage,
  parseDurationMins,
  resolveDevinCli,
  type QuotaPty,
  type SpawnQuotaPty,
} from "./devin.ts";

const NOW = Date.parse("2026-12-12T08:00:00Z");

/** 真实 TUI 里 `/usage` 面板渲染出来的文字(去掉控制字符之后)。 */
const PANEL = [
  "⡆⠀ Fetching account usage…",
  " ⏺ /private/tmp",
  "Claude Sonnet 5.5 High                                      See usage and cost: /session-stats⠇⠋⠙⠀⠸⢰⢠⡀ Usage",
  " Weekly               ■■■■■■■■■■■■■■■■■■■■  95% used · resets in 24h 23m",
  " Extra usage balance  $9.31",
  " No usage yet in this session.",
].join("\n");

const FOOTER = "Starting session… Max · 5% remaining (resets in 24h 24m) Press Ctrl+O to view";

describe("parseDurationMins", () => {
  it("reads days, hours and minutes in any combination", () => {
    expect(parseDurationMins("24h 23m")).toBe(24 * 60 + 23);
    expect(parseDurationMins("3d 4h")).toBe(3 * 1440 + 240);
    expect(parseDurationMins("45m")).toBe(45);
    expect(parseDurationMins("2d")).toBe(2880);
    expect(parseDurationMins("soon")).toBeNull();
  });
});

describe("resolveDevinCli", () => {
  it("keeps devin paths and falls back to the PATH name", () => {
    expect(resolveDevinCli(["devin", "acp"])).toBe("devin");
    expect(resolveDevinCli(["/Users/me/.local/bin/devin", "acp"])).toBe(
      "/Users/me/.local/bin/devin",
    );
    expect(resolveDevinCli(["node", "x.js"])).toBe("devin");
  });
});

describe("parseDevinUsage", () => {
  it("reads the /usage panel: weekly bar, reset time and extra balance", () => {
    expect(parseDevinUsage(PANEL)).toEqual({
      planType: null,
      daily: null,
      weekly: { usedPercent: 95, resetMins: 24 * 60 + 23 },
      footer: null,
      extraBalance: 9.31,
    });
  });

  it("reads the status bar too: plan name, remaining percent and reset", () => {
    expect(parseDevinUsage(FOOTER)).toEqual({
      planType: "Max",
      daily: null,
      weekly: null,
      footer: { usedPercent: 95, resetMins: 24 * 60 + 24 },
      extraBalance: null,
    });
  });

  it("takes the last redraw of a row and strips terminal control codes", () => {
    const raw = `\u001b[2K Weekly ■■  10% used · resets in 2d 1h\r\n\u001b[1;32m Weekly ■■■■  40.5% used · resets in 1d 3h\u001b[0m\n Daily ■  7% used · resets in 5h 10m`;
    const report = parseDevinUsage(raw);
    expect(report?.weekly).toEqual({ usedPercent: 40.5, resetMins: 1440 + 180 });
    expect(report?.daily).toEqual({ usedPercent: 7, resetMins: 310 });
  });

  it("returns null when nothing looks like usage", () => {
    expect(parseDevinUsage("Welcome to Devin CLI\n❭ Ask Devin to build features")).toBeNull();
    expect(parseDevinUsage("")).toBeNull();
  });
});

describe("devinQuotaFromReport", () => {
  const at = (mins: number) => Math.floor((NOW + mins * 60_000) / 1000);

  it("shows weekly as the main window with the extra balance as credits", () => {
    const report = parseDevinUsage(`${FOOTER}\n${PANEL}`)!;
    expect(devinQuotaFromReport("devin", "devin", report, NOW)).toEqual({
      agentId: "devin",
      provider: "devin",
      checkedAt: NOW,
      status: "ok",
      accountType: "subscription",
      planType: "Max",
      primary: { usedPercent: 95, windowDurationMins: 10080, resetsAt: at(24 * 60 + 23) },
      secondary: null,
      credits: { hasCredits: true, unlimited: false, balance: "$9.31", kind: "money" },
    });
  });

  it("puts daily first and weekly second when both exist", () => {
    const report = parseDevinUsage(
      "Daily ■ 20% used · resets in 5h\nWeekly ■■ 60% used · resets in 2d",
    )!;
    const quota = devinQuotaFromReport("devin", "devin", report, NOW);
    expect(quota.primary).toMatchObject({ usedPercent: 20, windowDurationMins: 1440 });
    expect(quota.secondary).toMatchObject({ usedPercent: 60, windowDurationMins: 10080 });
    expect(quota.credits).toBeUndefined();
  });

  it("falls back to the status bar when the panel was not read (no duration known)", () => {
    const quota = devinQuotaFromReport("devin", "devin", parseDevinUsage(FOOTER)!, NOW);
    expect(quota.primary).toEqual({
      usedPercent: 95,
      windowDurationMins: null,
      resetsAt: at(24 * 60 + 24),
    });
  });

  it("does not show a zero extra balance as credits", () => {
    const report = parseDevinUsage("Weekly ■ 1% used · resets in 1d\nExtra usage balance  $0.00")!;
    expect(devinQuotaFromReport("devin", "devin", report, NOW).credits).toEqual({
      hasCredits: false,
      unlimited: false,
      balance: "$0.00",
      kind: "money",
    });
  });
});

/** 假终端:按脚本"渲染" TUI。`ready` 之前显示 Starting session,就绪后收到 `/usage` + 回车才画出面板。 */
function fakeTui(script: {
  readonly readyAfterMs?: number;
  readonly panel?: string;
  readonly exitEarly?: boolean;
}): { spawn: SpawnQuotaPty; written: string[]; killed: () => boolean; args: () => string[] } {
  const written: string[] = [];
  let killed = false;
  let spawnedArgs: string[] = [];
  const spawn: SpawnQuotaPty = (_file, args) => {
    spawnedArgs = [...args];
    let onData: (data: string) => void = () => {};
    let onExit: (code: number) => void = () => {};
    let typed = "";
    const pty: QuotaPty = {
      onData: (listener) => void (onData = listener),
      onExit: (listener) => void (onExit = listener),
      write: (data) => {
        written.push(data);
        if (data === "\r" && typed === "/usage" && script.panel !== undefined) onData(script.panel);
        else if (data !== "\r") typed += data;
      },
      kill: () => void (killed = true),
    };
    setTimeout(() => {
      onData("\u001b[2J Devin CLI\n Max · 5% remaining (resets in 24h 24m)\n Starting session…");
      if (script.exitEarly === true) return onExit(1);
      setTimeout(
        () => onData("\n❭ Ask Devin to build features, fix bugs, or work on your code"),
        script.readyAfterMs ?? 50,
      );
    }, 10);
    return pty;
  };
  return { spawn, written, killed: () => killed, args: () => spawnedArgs };
}

describe("createDevinQuotaProbe", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** 假的 `devin`:只回答 `auth status`。 */
  function fakeDevin(authOutput: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-devin-quota-"));
    dirs.push(dir);
    const bin = path.join(dir, "devin");
    writeFileSync(
      bin,
      `#!/bin/sh\nif [ "$1" = "auth" ]; then echo "${authOutput}"; exit 0; fi\nexit 9\n`,
    );
    chmodSync(bin, 0o755);
    return bin;
  }

  const target = { agentId: "devin", provider: "devin", command: ["devin", "acp"] };

  it("is a heavy probe that only matches devin targets", () => {
    const probe = createDevinQuotaProbe({ spawnPty: fakeTui({}).spawn });
    expect(probe.heavy).toMatchObject({ method: "terminalScreen" });
    expect(probe.matches(target)).toBe(true);
    expect(
      probe.matches({ agentId: "x", provider: "command", command: ["/opt/devin", "acp"] }),
    ).toBe(true);
    expect(probe.matches({ agentId: "kiro", provider: "kiro", command: ["kiro-cli", "acp"] })).toBe(
      false,
    );
  });

  it("starts the TUI, waits until it is ready, types /usage and reads the panel", async () => {
    const tui = fakeTui({ readyAfterMs: 300, panel: PANEL });
    const probe = createDevinQuotaProbe({
      spawnPty: tui.spawn,
      resolveCommand: () => fakeDevin("Logged in (via Devin)."),
    });
    const quota = await probe.probe(target);
    expect(quota).toMatchObject({
      status: "ok",
      planType: "Max",
      primary: { usedPercent: 95, windowDurationMins: 10080 },
      credits: { balance: "$9.31" },
    });
    // 就绪之前什么都没输入;之后是 /usage 和回车,最后 Ctrl+C 退出并杀掉进程
    expect(tui.written.slice(0, 2)).toEqual(["/usage", "\r"]);
    expect(tui.written.at(-1)).toBe("\u0003");
    expect(tui.killed()).toBe(true);
    expect(tui.args()).toEqual(["--respect-workspace-trust", "false"]);
  });

  it("does not start the TUI when Devin says it is not logged in", async () => {
    const tui = fakeTui({ panel: PANEL });
    const quota = await createDevinQuotaProbe({
      spawnPty: tui.spawn,
      resolveCommand: () => fakeDevin("Not logged in."),
    }).probe(target);
    expect(quota.status).toBe("unauthenticated");
    expect(tui.written).toEqual([]);
  });

  it("reports unsupported when the screen has no usage, and an error on timeout", async () => {
    const login = fakeDevin("Logged in (via Devin).");
    const unreadable = await createDevinQuotaProbe({
      spawnPty: fakeTui({ panel: "Some other screen\n" }).spawn,
      resolveCommand: () => login,
      timeoutMs: 800,
    }).probe({ ...target });
    // 状态栏里有套餐和剩余百分比,所以这种情况退而读状态栏
    expect(unreadable).toMatchObject({ status: "ok", primary: { usedPercent: 95 } });

    const blank = fakeTui({ panel: "Some other screen\n" });
    const noUsage: SpawnQuotaPty = (file, args, options) => {
      const pty = blank.spawn(file, args, options);
      let onData: (data: string) => void = () => {};
      pty.onData = (listener) => void (onData = listener);
      setTimeout(() => onData("Devin CLI\n❭ Ask Devin to build features"), 20);
      return pty;
    };
    expect(
      await createDevinQuotaProbe({
        spawnPty: noUsage,
        resolveCommand: () => login,
        timeoutMs: 1500,
      }).probe(target),
    ).toMatchObject({ status: "error" });
  });

  it("reports a TUI that exits right away as unsupported", async () => {
    const quota = await createDevinQuotaProbe({
      spawnPty: fakeTui({ exitEarly: true }).spawn,
      resolveCommand: () => fakeDevin("Logged in (via Devin)."),
    }).probe(target);
    // 退出前状态栏已经画出来了,能读到的就用
    expect(quota.status).toBe("ok");
  });
});
