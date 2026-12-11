import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createKiroQuotaProbe, parseKiroUsage, parseKiroWhoami, resolveKiroCli } from "./kiro.ts";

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

  it("keeps a plan-only summary and rejects unrelated output", () => {
    expect(parseKiroUsage("Plan: KIRO PRO MAX | 1 usage breakdowns", NOW)).toEqual({
      planType: "Kiro Pro Max",
      primary: null,
      credits: null,
    });
    expect(parseKiroUsage("error: something went wrong", NOW)).toBeNull();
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

  /** 写一个假的 kiro-cli:whoami / chat 各自按给定的输出和退出码回答,并把参数记到 args.log。 */
  function fakeKiro(script: {
    readonly whoami: { readonly out: string; readonly code: number };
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
if (cmd === "chat" && spec.usage) {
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

  it("reports plan credits and email, runs /usage on V2 in the given cwd", async () => {
    const { bin, dir } = fakeKiro({
      whoami: { out: "Logged in with Google\nEmail: me@example.com\n", code: 0 },
      usage: {
        out: "Estimated Usage | resets on 2027-01-01 | KIRO FREE\nCredits (1.69 of 50 covered in plan), 3.4%\nManage your plan at https://app.kiro.dev/account/usage\n",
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
      credits: null,
    });
    const calls = readFileSync(path.join(dir, "args.log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { args: string[]; cwd: string });
    expect(calls.map((call) => call.args)).toEqual([
      ["whoami"],
      ["chat", "--no-interactive", "/usage", "--v2"],
    ]);
    expect(realpathSync(calls[1]!.cwd)).toBe(realpathSync(dir));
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
    expect(readFileSync(path.join(dir, "args.log"), "utf8").trim().split("\n")).toHaveLength(2);
  });

  it("reports a missing executable as an error", async () => {
    const probe = createKiroQuotaProbe({
      resolveCommand: () => path.join(os.tmpdir(), "zulv-no-such-kiro-cli"),
    });
    const quota = await probe.probe(target);
    expect(quota.status).toBe("error");
  });
});
