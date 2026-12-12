import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createGrokQuotaProbe, parseGrokQuota, resolveGrokCli } from "./grok.ts";

const NOW = 1_800_000_000_000;

/** `_x.ai/billing` 在这台机器上的真实输出(SuperGrok Lite,每周额度池)。 */
const WEEKLY = {
  config: {
    creditUsagePercent: 1,
    currentPeriod: {
      type: "USAGE_PERIOD_TYPE_WEEKLY",
      start: "2026-12-08T05:02:25.173+00:00",
      end: "2026-12-15T05:02:25.173+00:00",
    },
    prepaidBalance: { val: 0 },
    isUnifiedBillingUser: true,
    billingPeriodStart: "2026-12-08T05:02:25.173+00:00",
    billingPeriodEnd: "2026-12-15T05:02:25.173+00:00",
  },
  subscription_tier: "SuperGrok Lite",
};

describe("resolveGrokCli", () => {
  it("keeps grok paths and falls back to the PATH name", () => {
    expect(resolveGrokCli(["grok", "agent", "stdio"])).toBe("grok");
    expect(resolveGrokCli(["/Users/me/.zulv/tools/grok/1.0/bin/grok", "agent", "stdio"])).toBe(
      "/Users/me/.zulv/tools/grok/1.0/bin/grok",
    );
    expect(resolveGrokCli(["node", "x.js"])).toBe("grok");
  });
});

describe("parseGrokQuota", () => {
  it("reports the weekly pool: percent, reset time and plan", () => {
    const quota = parseGrokQuota("grok", "grok", WEEKLY, NOW);
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "subscription",
      planType: "SuperGrok Lite",
      primary: {
        usedPercent: 1,
        windowDurationMins: 7 * 24 * 60,
        resetsAt: Math.floor(Date.parse("2026-12-15T05:02:25.173Z") / 1000),
      },
      secondary: null,
    });
    expect(quota.extra).toBeUndefined();
    // 预付额度的单位不确定,不显示
    expect(JSON.stringify(quota)).not.toContain("prepaid");
  });

  it("leaves the window length out when the period is not a whole number of days (monthly plans)", () => {
    const quota = parseGrokQuota(
      "grok",
      "grok",
      {
        config: {
          creditUsagePercent: 42.26,
          currentPeriod: { start: "2026-12-01T00:00:00Z", end: "2027-01-01T00:00:00Z" },
        },
      },
      NOW,
    );
    expect(quota.primary).toMatchObject({ usedPercent: 42.3, windowDurationMins: null });
    expect(quota.primary?.resetsAt).toBe(Date.parse("2027-01-01T00:00:00Z") / 1000);
  });

  it("shows on-demand usage as a share of its cap, whatever the unit is", () => {
    const quota = parseGrokQuota(
      "grok",
      "grok",
      {
        ...WEEKLY,
        on_demand_enabled: true,
        config: { ...WEEKLY.config, onDemandCap: { val: 2000 }, onDemandUsed: { val: "500" } },
      },
      NOW,
    );
    expect(quota.extra).toEqual([
      { id: "onDemand", usedPercent: 25, windowDurationMins: null, resetsAt: null },
    ]);
    const spent = parseGrokQuota(
      "grok",
      "grok",
      {
        ...WEEKLY,
        config: { ...WEEKLY.config, onDemandCap: { val: 100 }, onDemandUsed: { val: 100 } },
      },
      NOW,
    );
    expect(spent.extra?.[0]).toMatchObject({ id: "onDemand", usedPercent: 100, limited: true });
  });

  it("hides on-demand usage when it is switched off or has no cap", () => {
    const withCap = { ...WEEKLY.config, onDemandCap: { val: 100 }, onDemandUsed: { val: 10 } };
    expect(
      parseGrokQuota("grok", "grok", { ...WEEKLY, on_demand_enabled: false, config: withCap }, NOW)
        .extra,
    ).toBeUndefined();
    expect(
      parseGrokQuota(
        "grok",
        "grok",
        { ...WEEKLY, config: { ...WEEKLY.config, onDemandCap: { val: 0 } } },
        NOW,
      ).extra,
    ).toBeUndefined();
  });

  it("says unsupported when the account reports no usage, and errors on garbage", () => {
    expect(
      parseGrokQuota("grok", "grok", { subscription_tier: "Free", config: {} }, NOW),
    ).toMatchObject({
      status: "unsupported",
      planType: "Free",
    });
    expect(parseGrokQuota("grok", "grok", "nope", NOW).status).toBe("error");
  });
});

describe("createGrokQuotaProbe", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** 假的 `grok agent stdio`:握手回 `{}`,`_x.ai/billing` 按 `answer` 回。 */
  function fakeGrok(answer: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-grok-quota-"));
    dirs.push(dir);
    const bin = path.join(dir, "grok");
    writeFileSync(
      bin,
      `#!${process.execPath}
if (process.argv.slice(2).join(" ") !== "agent stdio") process.exit(9);
const answer = ${answer};
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  const reply = request.method === "initialize" ? { result: {} }
    : request.method === "_x.ai/billing" ? answer : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: request.id, ...reply }) + "\\n");
});
`,
    );
    chmodSync(bin, 0o755);
    return bin;
  }

  const target = { agentId: "grok", provider: "grok", command: ["grok", "agent", "stdio"] };
  const probeWith = (bin: string, timeoutMs?: number) =>
    createGrokQuotaProbe({
      resolveCommand: () => bin,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });

  it("matches grok targets only", () => {
    const probe = createGrokQuotaProbe();
    expect(probe.matches(target)).toBe(true);
    expect(
      probe.matches({
        agentId: "mine",
        provider: "command",
        command: ["/opt/grok", "agent", "stdio"],
      }),
    ).toBe(true);
    expect(probe.matches({ agentId: "kiro", provider: "kiro", command: ["kiro-cli", "acp"] })).toBe(
      false,
    );
  });

  it("handshakes, asks _x.ai/billing and parses the answer", async () => {
    const bin = fakeGrok(`{ result: ${JSON.stringify(WEEKLY)} }`);
    const quota = await probeWith(bin).probe(target);
    expect(quota).toMatchObject({
      status: "ok",
      planType: "SuperGrok Lite",
      primary: { usedPercent: 1 },
    });
  });

  it("says a Grok without the method cannot report usage", async () => {
    const bin = fakeGrok(`{ error: { code: -32601, message: "Method not found" } }`);
    expect((await probeWith(bin).probe(target)).status).toBe("unsupported");
  });

  it("maps auth errors to unauthenticated and others to errors with the reason", async () => {
    const signedOut = fakeGrok(`{ error: { code: -32000, message: "Authentication required" } }`);
    expect((await probeWith(signedOut).probe(target)).status).toBe("unauthenticated");
    const broken = fakeGrok(`{ error: { code: -32603, message: "billing backend down" } }`);
    expect(await probeWith(broken).probe(target)).toMatchObject({
      status: "error",
      message: "billing backend down",
    });
  });

  it("reports a missing binary, an early exit and a timeout as errors", async () => {
    const missing = await probeWith(path.join(os.tmpdir(), "zulv-no-such-grok")).probe(target);
    expect(missing.status).toBe("error");

    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-grok-quota-"));
    dirs.push(dir);
    const quits = path.join(dir, "grok");
    writeFileSync(quits, "#!/bin/sh\nexit 1\n");
    chmodSync(quits, 0o755);
    expect((await probeWith(quits).probe(target)).message).toContain("exited");

    const hangs = path.join(dir, "grok-hang");
    writeFileSync(hangs, "#!/bin/sh\nsleep 30\n");
    chmodSync(hangs, 0o755);
    const timedOut = await probeWith(hangs, 300).probe(target);
    expect(timedOut.status).toBe("error");
    expect(timedOut.message).toContain("timed out");
  });
});
