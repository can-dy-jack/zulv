import { describe, expect, it } from "vite-plus/test";
import {
  commandCodeQuotaFromReport,
  createCommandCodeQuotaProbe,
  parseCommandCodeStatus,
  parseCommandCodeUsage,
  resolveCommandCodeCli,
} from "./commandcode.ts";
import type { QuotaPty, SpawnQuotaPty } from "./devin.ts";

const EN_SCREEN = `\u001b[2K
 USAGE  Go Plan · active

████████████████░░░░░░░░░░░░░░ 54% used
674 requests this month · 4 days to renew · Extra Credits: $12.50

Usage limits
5-hour  ░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ 0% · resets in 4h 1m

Weekly  █░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ 4% · resets in 4d 21h

Full breakdown at commandcode.ai/alice/settings/usage

Press Esc to close
`;

const ZH_SCREEN = `
 用量  Pro 套餐 · active

██████████░░░░░░░░░░░░░░░░░░░░ 已使用 35%
120 本月请求次数 · 10 天后续订 · 额外额度：$3.00

用量限额
5 小时  ████░░░░░░░░░░░░░░░░░░░░░░░░░░ 12% · 2h 30m 后重置

每周  ████████░░░░░░░░░░░░░░░░░░░░░░ 25% · 3d 5h 后重置

完整明细见 commandcode.ai/bob/settings/usage

按 Esc 关闭
`;

function fakePty(onSpawn: (args: ReadonlyArray<string>, emit: (text: string) => void) => void): {
  spawnPty: SpawnQuotaPty;
  calls: Array<ReadonlyArray<string>>;
} {
  const calls: Array<ReadonlyArray<string>> = [];
  const spawnPty: SpawnQuotaPty = (_file, args) => {
    calls.push(args);
    const dataListeners: Array<(data: string) => void> = [];
    const exitListeners: Array<(code: number) => void> = [];
    const emit = (text: string) => {
      for (const listener of dataListeners) listener(text);
    };
    let written = "";
    let triggered = false;
    const pty: QuotaPty = {
      onData(listener) {
        dataListeners.push(listener);
      },
      onExit(listener) {
        exitListeners.push(listener);
      },
      write(data) {
        written += data;
        if (!triggered && written.includes("/usage\r")) {
          triggered = true;
          onSpawn(args, emit);
        }
      },
      kill() {
        for (const listener of exitListeners) listener(0);
      },
    };
    setTimeout(() => emit("Command Code v1.96.1\n❯ "), 10);
    return pty;
  };
  return { spawnPty, calls };
}

describe("resolveCommandCodeCli", () => {
  it("resolves cmd binary from command or defaults to cmd", () => {
    expect(resolveCommandCodeCli(["cmd", "acp"])).toBe("cmd");
    expect(resolveCommandCodeCli(["/opt/tools/bin/cmd", "acp"])).toBe("/opt/tools/bin/cmd");
    expect(resolveCommandCodeCli(["C:\\tools\\command-code\\cmd.exe", "acp"])).toBe(
      "C:\\tools\\command-code\\cmd.exe",
    );
    expect(resolveCommandCodeCli(["other"])).toBe("cmd");
  });
});

describe("parseCommandCodeStatus", () => {
  it("parses authenticated, unauthenticated, and noisy output", () => {
    expect(
      parseCommandCodeStatus(
        '{"authenticated":true,"version":"1.96.1","user":"alice","provider":"command-code"}\n',
      ),
    ).toEqual({ state: "in", user: "alice" });
    expect(parseCommandCodeStatus('{"authenticated":false}\n')).toEqual({
      state: "out",
      user: null,
    });
    expect(parseCommandCodeStatus("not json")).toEqual({ state: "unknown", user: null });
  });
});

describe("parseCommandCodeUsage", () => {
  it("parses the English /usage screen with monthly, 5-hour, weekly, extra credits, and URL", () => {
    const report = parseCommandCodeUsage(EN_SCREEN);
    expect(report).toEqual({
      kind: "ok",
      planType: "Go",
      monthlyUsedPercent: 54,
      renewDays: 4,
      fiveHour: { usedPercent: 0, resetMins: 4 * 60 + 1 },
      weekly: { usedPercent: 4, resetMins: 4 * 24 * 60 + 21 * 60 },
      extraCredits: 12.5,
      usageUrl: "https://commandcode.ai/alice/settings/usage",
    });
  });

  it("parses the Chinese /usage screen", () => {
    const report = parseCommandCodeUsage(ZH_SCREEN);
    expect(report).toEqual({
      kind: "ok",
      planType: "Pro",
      monthlyUsedPercent: 35,
      renewDays: 10,
      fiveHour: { usedPercent: 12, resetMins: 2 * 60 + 30 },
      weekly: { usedPercent: 25, resetMins: 3 * 24 * 60 + 5 * 60 },
      extraCredits: 3,
      usageUrl: "https://commandcode.ai/bob/settings/usage",
    });
  });

  it("handles renews today and no window limits", () => {
    const report = parseCommandCodeUsage(`
 USAGE  Max Plan · active
██████░░░░ 60% used
10 requests this month · renews today
Press Esc to close
`);
    expect(report).toMatchObject({
      kind: "ok",
      planType: "Max",
      monthlyUsedPercent: 60,
      renewDays: 0,
      fiveHour: null,
      weekly: null,
    });
  });

  it("detects no billing data and unauthenticated states", () => {
    expect(
      parseCommandCodeUsage(`
 USAGE
No billing data found.
Visit Studio for usage details.
Press Esc to close
`),
    ).toMatchObject({ kind: "noBillingData" });
    expect(
      parseCommandCodeUsage(`
 USAGE
Not authenticated. Run /login to connect your account.
Press Esc to close
`),
    ).toMatchObject({ kind: "unauthenticated" });
    expect(parseCommandCodeUsage("random terminal noise")).toBeNull();
  });
});

describe("commandCodeQuotaFromReport", () => {
  it("maps monthly, 5-hour, and weekly windows in display order", () => {
    const now = Date.UTC(2026, 11, 12, 8, 0, 0);
    const report = parseCommandCodeUsage(EN_SCREEN)!;
    const snap = commandCodeQuotaFromReport("commandcode", "commandcode", report, now, "alice");
    expect(snap).toEqual({
      agentId: "commandcode",
      provider: "commandcode",
      checkedAt: now,
      status: "ok",
      accountType: "subscription",
      planType: "Go",
      email: "alice",
      primary: {
        id: "monthly",
        usedPercent: 54,
        windowDurationMins: null,
        resetsAt: Math.floor((now + 4 * 24 * 60 * 60_000) / 1000),
      },
      secondary: {
        usedPercent: 0,
        windowDurationMins: 300,
        resetsAt: Math.floor((now + (4 * 60 + 1) * 60_000) / 1000),
      },
      extra: [
        {
          usedPercent: 4,
          windowDurationMins: 7 * 24 * 60,
          resetsAt: Math.floor((now + (4 * 24 * 60 + 21 * 60) * 60_000) / 1000),
        },
      ],
      workspace: { name: null, url: "https://commandcode.ai/alice/settings/usage" },
      credits: { hasCredits: true, unlimited: false, balance: "$12.50", kind: "money" },
    });
  });
});

describe("createCommandCodeQuotaProbe", () => {
  it("matches commandcode targets without false-matching Windows cmd.exe", () => {
    const { spawnPty } = fakePty(() => {});
    const probe = createCommandCodeQuotaProbe({ spawnPty });
    expect(
      probe.matches({ agentId: "commandcode", provider: "commandcode", command: ["cmd", "acp"] }),
    ).toBe(true);
    expect(probe.matches({ agentId: "custom", provider: "custom", command: ["cmd", "acp"] })).toBe(
      true,
    );
    expect(
      probe.matches({
        agentId: "win",
        provider: "custom",
        command: ["C:\\Windows\\System32\\cmd.exe", "/c"],
      }),
    ).toBe(false);
    expect(probe.heavy).toEqual({ method: "terminalScreen", cacheMs: 5 * 60_000 });
  });

  it("short-circuits when status reports unauthenticated or local-only mode", async () => {
    const { spawnPty, calls } = fakePty(() => {});
    const probe = createCommandCodeQuotaProbe({
      spawnPty,
      checkStatus: async () => ({ state: "out", user: null }),
    });
    const unauth = await probe.probe({
      agentId: "commandcode",
      provider: "commandcode",
      command: ["cmd", "acp"],
    });
    expect(unauth.status).toBe("unauthenticated");
    expect(calls).toHaveLength(0);

    const byok = await probe.probe({
      agentId: "commandcode",
      provider: "commandcode",
      command: ["cmd", "acp"],
      env: { CMD_LOCAL_ONLY: "1" },
    });
    expect(byok.status).toBe("unsupported");
    expect(calls).toHaveLength(0);
  });

  it("drives the TUI and returns a parsed snapshot", async () => {
    const { spawnPty } = fakePty((_args, emit) => {
      emit("\n USAGE \nLoading…\n\nPress Esc to close\n");
      setTimeout(() => emit(EN_SCREEN), 20);
    });
    const probe = createCommandCodeQuotaProbe({
      spawnPty,
      checkStatus: async () => ({ state: "in", user: "alice" }),
    });
    const snap = await probe.probe({
      agentId: "commandcode",
      provider: "commandcode",
      command: ["cmd", "acp"],
    });
    expect(snap.status).toBe("ok");
    expect(snap.planType).toBe("Go");
    expect(snap.email).toBe("alice");
    expect(snap.primary?.usedPercent).toBe(54);
    expect(snap.secondary?.usedPercent).toBe(0);
    expect(snap.extra?.[0]?.usedPercent).toBe(4);
  });

  it("retries with fallback args when an older CLI rejects lean flags", async () => {
    const calls: Array<ReadonlyArray<string>> = [];
    const spawnPty: SpawnQuotaPty = (_file, args) => {
      calls.push(args);
      const dataListeners: Array<(data: string) => void> = [];
      const exitListeners: Array<(code: number) => void> = [];
      const emit = (text: string) => {
        for (const listener of dataListeners) listener(text);
      };
      let written = "";
      let triggered = false;
      const pty: QuotaPty = {
        onData: (listener) => dataListeners.push(listener),
        onExit: (listener) => exitListeners.push(listener),
        write: (data) => {
          written += data;
          if (!triggered && written.includes("/usage\r")) {
            triggered = true;
            setTimeout(() => emit(EN_SCREEN), 10);
          }
        },
        kill: () => {
          for (const listener of exitListeners) listener(0);
        },
      };
      if (calls.length === 1) {
        setTimeout(() => {
          emit("error: unknown option '--safe-mode'\n");
          for (const listener of exitListeners) listener(1);
        }, 10);
      } else {
        setTimeout(() => emit("Command Code\n❯ "), 10);
      }
      return pty;
    };
    const probe = createCommandCodeQuotaProbe({
      spawnPty,
      checkStatus: async () => ({ state: "in", user: "alice" }),
    });
    const snap = await probe.probe({
      agentId: "commandcode",
      provider: "commandcode",
      command: ["cmd", "acp"],
    });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain("--safe-mode");
    expect(calls[1]).toEqual(["--trust", "--skip-onboarding"]);
    expect(snap.status).toBe("ok");
  });
});
