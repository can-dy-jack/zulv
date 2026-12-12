import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createOpencodeQuotaProbe, parseOpencodeQuota, resolveOpencodeCli } from "./opencode.ts";

const NOW = 1_800_000_000_000;
const RESET_MS = 1_798_761_600_000;

/** `opencode api experimental.usage.limits` 在这台机器上的真实输出(没订阅 Go,只有一条预算)。 */
const BUDGET_ONLY = {
  location: { directory: "/Users/me" },
  data: {
    workspace: {
      id: "wrk_1",
      name: "coding",
      usageURL: "https://opencode.ai/console/wrk_1/activity/overview",
    },
    budgets: [
      {
        id: "rule_legacy_budget_34501",
        limit: 20,
        spent: 0.10934792,
        scope: "combined",
        per: "set",
        coverage: "all",
        models: [],
        vendors: [],
        picked: false,
        shared: true,
        resetsAt: RESET_MS,
      },
    ],
  },
};

const GO = {
  rolling: { percent: 12.5, limited: false, resetsAt: RESET_MS - 3_600_000 },
  weekly: { percent: 40, limited: false, resetsAt: RESET_MS - 86_400_000 },
  monthly: { percent: 100, limited: true, resetsAt: RESET_MS },
};

describe("resolveOpencodeCli", () => {
  it("keeps opencode paths and falls back to the PATH name", () => {
    expect(resolveOpencodeCli(["opencode", "acp"])).toBe("opencode");
    expect(resolveOpencodeCli(["/Users/me/.opencode/bin/opencode", "acp"])).toBe(
      "/Users/me/.opencode/bin/opencode",
    );
    expect(resolveOpencodeCli(["node", "something.js"])).toBe("opencode");
  });
});

describe("parseOpencodeQuota", () => {
  it("shows a Console budget with everything opencode reports about it", () => {
    const quota = parseOpencodeQuota("opencode", "opencode", BUDGET_ONLY, NOW);
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "unknown",
      primary: null,
      secondary: null,
      workspace: { name: "coding", url: "https://opencode.ai/console/wrk_1/activity/overview" },
    });
    expect(quota.planType).toBeUndefined();
    expect(quota.extra).toEqual([
      {
        id: "budget",
        usedPercent: 0.5,
        windowDurationMins: null,
        resetsAt: RESET_MS / 1000,
        used: 0.10934792,
        limit: 20,
        unit: "usd",
        budget: {
          scope: "combined",
          per: "set",
          coverage: "all",
          shared: true,
          picked: false,
          vendors: [],
          inputPriceAtLeast: null,
          models: [],
        },
      },
    ]);
  });

  it("maps the Go windows: 5 hours and weekly first, monthly and budgets after", () => {
    const response = {
      data: {
        ...BUDGET_ONLY.data,
        go: GO,
        budgets: [
          {
            id: "b2",
            limit: 50,
            spent: 50,
            scope: "each",
            per: "model",
            coverage: "models",
            models: [
              { providerID: "opencode", modelID: "m1", name: "GPT 5.6 Sol", spent: 20 },
              { providerID: "opencode", modelID: "m2", name: "Claude Opus 5" },
            ],
            vendors: ["openai"],
            inputPriceAtLeast: 3,
            picked: true,
            shared: false,
            resetsAt: RESET_MS,
          },
        ],
      },
    };
    const quota = parseOpencodeQuota("opencode", "opencode", response, NOW);
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "subscription",
      planType: "Go",
      primary: { id: "goRolling", usedPercent: 12.5, windowDurationMins: 300, limited: false },
      secondary: { id: "goWeekly", usedPercent: 40, windowDurationMins: 10080 },
    });
    expect(quota.primary?.resetsAt).toBe((RESET_MS - 3_600_000) / 1000);
    expect(quota.extra).toHaveLength(2);
    expect(quota.extra?.[0]).toMatchObject({
      id: "goMonthly",
      usedPercent: 100,
      windowDurationMins: null,
      limited: true,
    });
    expect(quota.extra?.[1]).toMatchObject({
      id: "budget",
      usedPercent: 100,
      used: 50,
      limit: 50,
      unit: "usd",
      limited: true,
      budget: {
        scope: "each",
        per: "model",
        coverage: "models",
        picked: true,
        vendors: ["openai"],
        inputPriceAtLeast: 3,
        models: [
          { name: "GPT 5.6 Sol", spent: 20 },
          { name: "Claude Opus 5", spent: null },
        ],
      },
    });
  });

  it("treats a rate-limited Go window as spent even if its percent says 99", () => {
    const quota = parseOpencodeQuota(
      "opencode",
      "opencode",
      {
        data: {
          go: { ...GO, rolling: { percent: 99, limited: true, resetsAt: RESET_MS } },
          budgets: [],
        },
      },
      NOW,
    );
    expect(quota.primary).toMatchObject({ usedPercent: 100, limited: true });
  });

  it("is unauthenticated when opencode is not signed in to a Console workspace", () => {
    expect(
      parseOpencodeQuota("opencode", "opencode", { location: {}, data: null }, NOW),
    ).toMatchObject({ status: "unauthenticated", accountType: "unknown" });
  });

  it("turns the API's own error bodies into a status with the reason", () => {
    expect(
      parseOpencodeQuota(
        "opencode",
        "opencode",
        {
          _tag: "ServiceUnavailableError",
          message: "OpenCode Go usage is unavailable: Transport error",
          service: "opencode",
        },
        NOW,
      ),
    ).toMatchObject({
      status: "error",
      message: "OpenCode Go usage is unavailable: Transport error",
    });
    expect(
      parseOpencodeQuota("opencode", "opencode", { _tag: "UnauthorizedError", message: "x" }, NOW)
        .status,
    ).toBe("unauthenticated");
  });

  it("reports an error for a response it cannot read", () => {
    expect(parseOpencodeQuota("opencode", "opencode", { nope: true }, NOW).status).toBe("error");
    expect(parseOpencodeQuota("opencode", "opencode", "x", NOW).status).toBe("error");
  });

  it("treats a zero budget as used up", () => {
    const quota = parseOpencodeQuota(
      "opencode",
      "opencode",
      {
        data: {
          budgets: [
            {
              id: "z",
              limit: 0,
              spent: 0,
              scope: "each",
              per: "set",
              coverage: "all",
              models: [],
              vendors: [],
              picked: false,
              shared: false,
              resetsAt: RESET_MS,
            },
          ],
        },
      },
      NOW,
    );
    expect(quota.extra?.[0]).toMatchObject({ usedPercent: 100 });
  });
});

describe("createOpencodeQuotaProbe", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function fakeOpencode(script: string): string {
    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-opencode-quota-"));
    dirs.push(dir);
    const bin = path.join(dir, "opencode");
    writeFileSync(bin, `#!/bin/sh\n${script}\n`);
    chmodSync(bin, 0o755);
    return bin;
  }

  const target = { agentId: "opencode", provider: "opencode", command: ["opencode", "acp"] };

  it("matches opencode targets only", () => {
    const probe = createOpencodeQuotaProbe();
    expect(probe.matches(target)).toBe(true);
    expect(
      probe.matches({ agentId: "mine", provider: "command", command: ["/opt/opencode", "acp"] }),
    ).toBe(true);
    expect(probe.matches({ agentId: "kiro", provider: "kiro", command: ["kiro-cli", "acp"] })).toBe(
      false,
    );
  });

  it("asks `opencode api experimental.usage.limits` and parses the answer", async () => {
    const bin = fakeOpencode(
      `[ "$1 $2" = "api experimental.usage.limits" ] || exit 9\ncat <<'EOF'\n${JSON.stringify(BUDGET_ONLY)}\nEOF`,
    );
    const quota = await createOpencodeQuotaProbe({ resolveCommand: () => bin }).probe(target);
    expect(quota).toMatchObject({ status: "ok", workspace: { name: "coding" } });
    expect(quota.extra).toHaveLength(1);
  });

  it("says an opencode without the operation cannot report usage", async () => {
    const bin = fakeOpencode(
      `echo "UnknownError: Operation not found: experimental.usage.limits" >&2\nexit 1`,
    );
    const quota = await createOpencodeQuotaProbe({ resolveCommand: () => bin }).probe(target);
    expect(quota.status).toBe("unsupported");
  });

  it("reports other failures with the first line of what opencode said", async () => {
    const bin = fakeOpencode(`echo "connection refused" >&2\nexit 1`);
    const quota = await createOpencodeQuotaProbe({ resolveCommand: () => bin }).probe(target);
    expect(quota).toMatchObject({ status: "error", message: "connection refused" });
  });

  it("reports a missing binary and a timeout as errors", async () => {
    const missing = await createOpencodeQuotaProbe({
      resolveCommand: () => path.join(os.tmpdir(), "zulv-no-such-opencode"),
    }).probe(target);
    expect(missing.status).toBe("error");

    const slow = fakeOpencode("sleep 30");
    const timedOut = await createOpencodeQuotaProbe({
      resolveCommand: () => slow,
      timeoutMs: 300,
    }).probe(target);
    expect(timedOut).toMatchObject({ status: "error" });
    expect(timedOut.message).toContain("timed out");
  });
});
