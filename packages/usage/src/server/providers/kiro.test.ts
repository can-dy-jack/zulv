import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  createKiroQuotaProbe,
  parseKiroAcpUsage,
  parseKiroUsage,
  parseKiroWhoami,
  resolveKiroCli,
} from "./kiro.ts";

const NOW = new Date(2026, 11, 11, 12, 0, 0);

function localMidnight(year: number, month: number, day: number): number {
  return Math.floor(new Date(year, month - 1, day).getTime() / 1000);
}

describe("resolveKiroCli", () => {
  it("keeps kiro-cli paths and falls back to the PATH name", () => {
    expect(resolveKiroCli(["kiro-cli", "acp"])).toBe("kiro-cli");
    expect(resolveKiroCli(["/Users/me/.zulv/tools/kiro/3.8.2/kirocli/bin/kiro-cli", "acp"])).toBe(
      "/Users/me/.zulv/tools/kiro/3.8.2/kirocli/bin/kiro-cli",
    );
    expect(resolveKiroCli(["node", "something.js"])).toBe("kiro-cli");
  });
});

describe("parseKiroUsage", () => {
  it("parses the 3.x estimated usage report", () => {
    const report = parseKiroUsage(
      [
        "\u001b[1mEstimated Usage\u001b[0m | resets on 2027-01-01 | KIRO FREE",
        "Credits (1.69 of 50 covered in plan), 3.4%",
        "Manage your plan at https://app.kiro.dev/account/usage",
      ].join("\n"),
      NOW,
    );
    expect(report).toEqual({
      planType: "Kiro Free",
      primary: {
        usedPercent: 3.4,
        windowDurationMins: null,
        resetsAt: localMidnight(2027, 1, 1),
        used: 1.69,
        limit: 50,
      },
      credits: null,
    });
  });

  it("parses the legacy boxed report with bonus credits", () => {
    const report = parseKiroUsage(
      [
        "┏━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┓",
        "┃                         | KIRO PRO+ ┃",
        "┣━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┫",
        "┃ Monthly credits:                ┃",
        "┃ ████████ 25% (resets on 01/01)  ┃",
        "┃  (250.00 of 1,000 covered in plan) ┃",
        "┃ Bonus credits:                  ┃",
        "┃ 12.5/100 credits used, expires in 88 days ┃",
        "┗━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━┛",
      ].join("\n"),
      NOW,
    );
    expect(report).toEqual({
      planType: "Kiro Pro+",
      primary: {
        usedPercent: 25,
        windowDurationMins: null,
        resetsAt: localMidnight(2027, 1, 1),
        used: 250,
        limit: 1000,
      },
      credits: { hasCredits: true, unlimited: false, balance: "87.5" },
    });
  });

  it("parses 3.14 multi-pool bonus credits (holiday and trial) into extra windows and total remaining", () => {
    const report = parseKiroUsage(
      [
        "Estimated Usage | resets on 2027-01-01 | KIRO PRO+",
        "Bonus credits",
        "Kiro holiday credits: 100.5/10000 credits used, expires in 38 days",
        "Trial credits: 0.00/500 credits used, expires in 363 days",
        "Credits (0.00 of 574 covered in plan), 0.0%",
        "Additional credits:",
        "  Add-on credits available for purchase",
        "Manage your plan or purchase add-on credits at https://app.kiro.dev/account/usage",
      ].join("\n"),
      NOW,
    );
    const inDays = (days: number) =>
      localMidnight(NOW.getFullYear(), NOW.getMonth() + 1, NOW.getDate() + days);
    expect(report).toEqual({
      planType: "Kiro Pro+",
      primary: {
        usedPercent: 0,
        windowDurationMins: null,
        resetsAt: localMidnight(2027, 1, 1),
        used: 0,
        limit: 574,
      },
      credits: { hasCredits: true, unlimited: false, balance: "10399.5" },
      extra: [
        {
          usedPercent: 1,
          windowDurationMins: null,
          resetsAt: null,
          expiresAt: inDays(38),
          label: "Kiro holiday credits",
          used: 100.5,
          limit: 10_000,
        },
        {
          usedPercent: 0,
          windowDurationMins: null,
          resetsAt: null,
          expiresAt: inDays(363),
          label: "Trial credits",
          used: 0,
          limit: 500,
        },
      ],
    });
  });

  it("keeps a plan-only summary and rejects unrelated output", () => {
    expect(parseKiroUsage("Plan: KIRO PRO MAX | 1 usage breakdowns", NOW)).toEqual({
      planType: "Kiro Pro Max",
      primary: null,
      credits: null,
    });
    expect(parseKiroUsage("error: something went wrong", NOW)).toBeNull();
  });
});

describe("parseKiroAcpUsage", () => {
  it("maps usageBreakdowns, bonusCredits and active addOnCredits from ACP getUsage data", () => {
    const report = parseKiroAcpUsage(
      {
        planName: "KIRO PRO+",
        billingCycleReset: "2027-01-01",
        overagesEnabled: false,
        isEnterprise: false,
        usageBreakdowns: [
          {
            resourceType: "CREDIT",
            displayName: "Credits",
            used: 11.4,
            limit: 574,
            percentage: 1,
            hasLimit: true,
          },
        ],
        bonusCredits: [
          { name: "Kiro holiday credits", used: 0, total: 10_000, daysUntilExpiry: 38 },
          { name: "Trial credits", used: 25, total: 500, daysUntilExpiry: 363 },
        ],
        addOnCredits: [
          { used: 10, total: 100, expiresAt: "Feb 01, 2027", isActive: true },
          { used: 50, total: 50, expiresAt: "Dec 01, 2026", isActive: false },
        ],
        overageCapable: true,
      },
      NOW,
    );
    expect(report?.planType).toBe("Kiro Pro+");
    expect(report?.primary).toEqual({
      usedPercent: 2,
      windowDurationMins: null,
      resetsAt: localMidnight(2027, 1, 1),
      used: 11.4,
      limit: 574,
    });
    expect(report?.credits).toEqual({
      hasCredits: true,
      unlimited: false,
      balance: "10475",
    });
    expect(report?.extra).toHaveLength(3);
    expect(report?.extra?.[0]).toEqual({
      usedPercent: 0,
      windowDurationMins: null,
      resetsAt: null,
      expiresAt: localMidnight(NOW.getFullYear(), NOW.getMonth() + 1, NOW.getDate() + 38),
      label: "Kiro holiday credits",
      used: 0,
      limit: 10_000,
    });
    expect(report?.extra?.[2]).toMatchObject({
      label: "Add-on credits",
      used: 10,
      limit: 100,
      expiresAt: Math.floor(Date.parse("2027-02-01T00:00:00Z") / 1000),
    });
  });

  it("rejects unrecognized payloads", () => {
    expect(parseKiroAcpUsage(null, NOW)).toBeNull();
    expect(parseKiroAcpUsage({}, NOW)).toBeNull();
    expect(parseKiroAcpUsage({ usageBreakdowns: [] }, NOW)).toBeNull();
  });
});

describe("parseKiroWhoami", () => {
  it("reads the email and detects a missing login", () => {
    expect(parseKiroWhoami("Logged in with Google\nEmail: me@example.com\n", 0)).toEqual({
      loggedIn: true,
      email: "me@example.com",
    });
    expect(parseKiroWhoami("Logged in with Builder ID\n", 0)).toEqual({
      loggedIn: true,
      email: null,
    });
    expect(parseKiroWhoami("error: Not logged in\n", 1)).toEqual({
      loggedIn: false,
      email: null,
    });
  });
});

describe("createKiroQuotaProbe", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** 写一个假的 kiro-cli:whoami / acp(JSON-RPC stdio)/ chat 各自按脚本回答,并把参数记到 args.log。 */
  function fakeKiro(script: {
    readonly whoami: { readonly out: string; readonly code: number };
    readonly acp?:
      | { readonly result: unknown }
      | { readonly rpcError: { readonly code: number; readonly message: string } };
    readonly usage?: { readonly out: string; readonly code: number; readonly lingerMs?: number };
  }): { readonly bin: string; readonly dir: string } {
    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-kiro-quota-"));
    dirs.push(dir);
    const bin = path.join(dir, "kiro-cli");
    const body = `#!${process.execPath}
const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(path.join(dir, "args.log"))}, JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
const spec = ${JSON.stringify(script)};
const cmd = process.argv[2];
if (cmd === "whoami") {
  process.stdout.write(spec.whoami.out);
  process.exit(spec.whoami.code);
}
if (cmd === "acp") {
  let buf = "";
  process.stdin.on("data", (chunk) => {
    buf += chunk.toString("utf8");
    let i;
    while ((i = buf.indexOf("\\n")) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.method === "initialize") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }) + "\\n");
      } else if (msg.method === "_kiro/account/getUsage") {
        const acp = spec.acp ?? { rpcError: { code: -32601, message: "Method not found" } };
        const reply = acp.rpcError
          ? { jsonrpc: "2.0", id: msg.id, error: acp.rpcError }
          : { jsonrpc: "2.0", id: msg.id, result: acp.result };
        process.stdout.write(JSON.stringify(reply) + "\\n");
      }
    }
  });
  process.stdin.resume();
} else if (cmd === "chat" && spec.usage) {
  process.stdout.write(spec.usage.out);
  setTimeout(() => process.exit(spec.usage.code), spec.usage.lingerMs ?? 0);
} else {
  process.stderr.write("unexpected");
  process.exit(2);
}
`;
    writeFileSync(bin, body);
    chmodSync(bin, 0o755);
    return { bin, dir };
  }

  const target = { agentId: "kiro", provider: "kiro", command: ["kiro-cli", "acp"] };

  it("matches Kiro targets only", () => {
    const probe = createKiroQuotaProbe();
    expect(probe.matches(target)).toBe(true);
    expect(
      probe.matches({ agentId: "mine", provider: "command", command: ["/opt/kiro-cli", "acp"] }),
    ).toBe(true);
    expect(probe.matches({ agentId: "codex", provider: "codex", command: ["codex-acp"] })).toBe(
      false,
    );
  });

  it("queries bonus credits via ACP getUsage without starting a chat session", async () => {
    const { bin, dir } = fakeKiro({
      whoami: { out: "Logged in with Google\nEmail: me@example.com\n", code: 0 },
      acp: {
        result: {
          success: true,
          message: "Plan: KIRO PRO+ | 1 usage breakdowns",
          data: {
            planName: "KIRO PRO+",
            billingCycleReset: "2027-01-01",
            usageBreakdowns: [
              {
                resourceType: "CREDIT",
                displayName: "Credits",
                used: 0,
                limit: 574,
                hasLimit: true,
              },
            ],
            bonusCredits: [
              { name: "Kiro holiday credits", used: 0, total: 10_000, daysUntilExpiry: 38 },
              { name: "Trial credits", used: 0, total: 500, daysUntilExpiry: 363 },
            ],
            addOnCredits: [],
          },
        },
      },
    });
    const probe = createKiroQuotaProbe({ resolveCommand: () => bin, cwd: dir });
    const quota = await probe.probe(target);
    expect(quota).toMatchObject({
      agentId: "kiro",
      provider: "kiro",
      status: "ok",
      accountType: "subscription",
      planType: "Kiro Pro+",
      email: "me@example.com",
      primary: { usedPercent: 0, used: 0, limit: 574 },
      credits: { hasCredits: true, unlimited: false, balance: "10500" },
    });
    expect(quota.extra?.map((win) => [win.label, win.used, win.limit])).toEqual([
      ["Kiro holiday credits", 0, 10_000],
      ["Trial credits", 0, 500],
    ]);
    const calls = readFileSync(path.join(dir, "args.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string[]; cwd: string });
    expect(calls.map((call) => call.args)).toEqual([["whoami"], ["acp"]]);
  });

  it("falls back to /usage --v2 in the given cwd when ACP getUsage is unsupported", async () => {
    const { bin, dir } = fakeKiro({
      whoami: { out: "Logged in with Google\nEmail: me@example.com\n", code: 0 },
      usage: {
        out: "Estimated Usage | resets on 2027-01-01 | KIRO FREE\nBonus credits\nKiro holiday credits: 0.00/10000 credits used, expires in 38 days\nCredits (1.69 of 50 covered in plan), 3.4%\nManage your plan at https://app.kiro.dev/account/usage\n",
        code: 0,
        // CLI 打印完还要好几秒才退出:看到结尾那行就该返回,不等它
        lingerMs: 30_000,
      },
    });
    const probe = createKiroQuotaProbe({ resolveCommand: () => bin, cwd: dir });
    const started = Date.now();
    const quota = await probe.probe(target);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(quota).toMatchObject({
      agentId: "kiro",
      provider: "kiro",
      status: "ok",
      accountType: "subscription",
      planType: "Kiro Free",
      email: "me@example.com",
      primary: { usedPercent: 3.4, windowDurationMins: null, used: 1.69, limit: 50 },
      credits: { hasCredits: true, unlimited: false, balance: "10000" },
    });
    expect(quota.extra?.map((win) => win.label)).toEqual(["Kiro holiday credits"]);
    const calls = readFileSync(path.join(dir, "args.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string[]; cwd: string });
    expect(calls.map((call) => call.args)).toEqual([
      ["whoami"],
      ["acp"],
      ["chat", "--no-interactive", "/usage", "--v2"],
    ]);
    expect(realpathSync(calls[2]!.cwd)).toBe(realpathSync(dir));
  });

  it("is unauthenticated without starting a chat when whoami fails", async () => {
    const { bin, dir } = fakeKiro({ whoami: { out: "error: Not logged in\n", code: 1 } });
    const probe = createKiroQuotaProbe({ resolveCommand: () => bin, cwd: dir });
    const quota = await probe.probe(target);
    expect(quota.status).toBe("unauthenticated");
    expect(readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n")).toHaveLength(1);
  });

  it("reports an error when the CLI rejects the V2 flag instead of falling back to V3", async () => {
    const { bin, dir } = fakeKiro({
      whoami: { out: "Logged in with Google\n", code: 0 },
      usage: { out: "error: unexpected argument '--v2' found\n", code: 2 },
    });
    const probe = createKiroQuotaProbe({ resolveCommand: () => bin, cwd: dir });
    const quota = await probe.probe(target);
    expect(quota.status).toBe("error");
    expect(quota.message).toContain("--v2");
    expect(readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n")).toHaveLength(3);
  });

  it("reports a missing executable as an error", async () => {
    const probe = createKiroQuotaProbe({
      resolveCommand: () => path.join(os.tmpdir(), "zulv-no-such-kiro-cli"),
    });
    const quota = await probe.probe(target);
    expect(quota.status).toBe("error");
  });
});
