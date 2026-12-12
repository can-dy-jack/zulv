import { describe, expect, it } from "vite-plus/test";
import { parseCopilotQuota, createCopilotQuotaProbe, isCopilotTarget } from "./copilot.ts";

/** 实测的 `copilot_internal/user`(token 计费,免费额度池)。 */
const tokenBillingResponse = {
  login: "octocat",
  access_type_sku: "free_limited_copilot",
  copilot_plan: "individual",
  quota_reset_date: "2027-01-01",
  quota_reset_date_utc: "2027-01-01T00:00:00.000Z",
  token_based_billing: true,
  quota_snapshots: {
    chat: {
      quota_id: "chat",
      entitlement: 200,
      remaining: 196,
      credits_used: 3,
      percent_remaining: 98.0,
      unlimited: false,
      has_quota: true,
      overage_permitted: false,
      overage_count: 0,
      quota_reset_at: 0,
      token_based_billing: true,
    },
    completions: {
      quota_id: "completions",
      entitlement: 2000,
      remaining: 2000,
      credits_used: 0,
      percent_remaining: 100.0,
      unlimited: false,
      has_quota: true,
      quota_reset_at: 0,
      token_based_billing: true,
    },
    premium_interactions: {
      quota_id: "premium_interactions",
      entitlement: 0,
      remaining: 0,
      credits_used: 0,
      percent_remaining: 0,
      unlimited: false,
      has_quota: false,
      quota_reset_at: 0,
      token_based_billing: true,
    },
  },
};

describe("isCopilotTarget", () => {
  it("matches the registry provider, the managed bin and npx launchers, and nothing else", () => {
    const target = (provider: string, command: ReadonlyArray<string>) => ({
      agentId: provider,
      provider,
      command,
    });
    expect(isCopilotTarget(target("github-copilot-cli", ["--acp"]))).toBe(true);
    expect(
      isCopilotTarget(
        target("work", [
          "/Users/me/.zulv/tools/registry-github-copilot-cli/1.0.122/node_modules/.bin/copilot",
          "--acp",
        ]),
      ),
    ).toBe(true);
    expect(isCopilotTarget(target("work", ["npx", "-y", "@github/copilot@1.0.122", "--acp"]))).toBe(
      true,
    );
    expect(isCopilotTarget(target("claude", ["claude-agent-acp"]))).toBe(false);
    expect(isCopilotTarget(target("work", ["npx", "-y", "@github/copilot-chat@1.0.0"]))).toBe(
      false,
    );
  });
});

describe("parseCopilotQuota", () => {
  it("reads the token-billing pools, skipping a disabled one, and links the usage page", () => {
    const quota = parseCopilotQuota("copilot", "github-copilot-cli", tokenBillingResponse, 1000);
    expect(quota.status).toBe("ok");
    expect(quota.accountType).toBe("subscription");
    expect(quota.planType).toBe("free");
    expect(quota.primary).toMatchObject({
      id: "copilotChat",
      usedPercent: 1.5,
      used: 3,
      limit: 200,
      resetsAt: Date.parse("2027-01-01T00:00:00.000Z") / 1000,
    });
    expect(quota.secondary).toMatchObject({
      id: "copilotCompletions",
      usedPercent: 0,
      limit: 2000,
    });
    expect(quota.extra ?? []).toEqual([]);
    expect(quota.workspace).toEqual({
      name: "octocat",
      url: "https://github.com/settings/copilot",
    });
  });

  it("puts legacy premium requests first and marks a used-up pool as limited", () => {
    const quota = parseCopilotQuota(
      "copilot",
      "github-copilot-cli",
      {
        login: "octocat",
        access_type_sku: "copilot_for_business_seat",
        copilot_plan: "business",
        quota_snapshots: {
          premium_interactions: {
            entitlement: 300,
            remaining: 0,
            credits_used: 300,
            percent_remaining: 0,
            unlimited: false,
            has_quota: true,
          },
          chat: { entitlement: 1000, remaining: 1000, credits_used: 0, has_quota: true },
        },
      },
      1000,
    );
    expect(quota.status).toBe("ok");
    expect(quota.planType).toBe("business");
    expect(quota.primary).toMatchObject({
      id: "copilotPremium",
      usedPercent: 100,
      used: 300,
      limit: 300,
      limited: true,
      resetsAt: null,
    });
    expect(quota.secondary).toMatchObject({ id: "copilotChat", usedPercent: 0 });
  });

  it("falls back to percent_remaining when no credit counts are given", () => {
    const quota = parseCopilotQuota(
      "copilot",
      "github-copilot-cli",
      { quota_snapshots: { chat: { percent_remaining: 73.4, has_quota: true } } },
      1000,
    );
    expect(quota.status).toBe("ok");
    expect(quota.primary).toMatchObject({ id: "copilotChat", usedPercent: 26.6 });
    expect(quota.primary?.used).toBeUndefined();
    expect(quota.primary?.limit).toBeUndefined();
  });

  it("reports unsupported when nothing is metered, and error for junk", () => {
    const none = parseCopilotQuota(
      "copilot",
      "github-copilot-cli",
      {
        access_type_sku: "free_limited_copilot",
        quota_snapshots: {
          chat: { unlimited: true, has_quota: true },
          premium_interactions: { entitlement: 0, remaining: 0, has_quota: false },
        },
      },
      1000,
    );
    expect(none.status).toBe("unsupported");
    expect(none.planType).toBe("free");

    expect(parseCopilotQuota("copilot", "github-copilot-cli", null, 1000)).toMatchObject({
      status: "error",
      accountType: "unknown",
    });
  });
});

const fakeGh = (body: string, exitCode = 0): ReadonlyArray<string> => {
  const stream = exitCode === 0 ? "stdout" : "stderr";
  return [
    process.execPath,
    "-e",
    `process.${stream}.write(${JSON.stringify(body)}); process.exit(${String(exitCode)});`,
  ];
};

describe("createCopilotQuotaProbe", () => {
  const target = {
    agentId: "copilot",
    provider: "github-copilot-cli",
    command: ["copilot", "--acp"],
  };

  it("runs gh and parses the account pools", async () => {
    const probe = createCopilotQuotaProbe({
      command: fakeGh(JSON.stringify(tokenBillingResponse)),
    });
    const quota = await probe.probe(target);
    expect(quota.status).toBe("ok");
    expect(quota.primary?.id).toBe("copilotChat");
  });

  it("reports an unauthenticated gh, a missing Copilot plan, and anything else", async () => {
    const unauthenticated = createCopilotQuotaProbe({
      command: fakeGh(
        "To get started with GitHub CLI, please run:  gh auth login\nAlternatively, populate the GH_TOKEN environment variable with a GitHub API authentication token.",
        4,
      ),
    });
    expect((await unauthenticated.probe(target)).status).toBe("unauthenticated");

    const missing = createCopilotQuotaProbe({ command: fakeGh("gh: Not Found (HTTP 404)", 1) });
    expect((await missing.probe(target)).status).toBe("unsupported");

    const broken = createCopilotQuotaProbe({ command: fakeGh("gh: Server Error (HTTP 502)", 1) });
    const brokenQuota = await broken.probe(target);
    expect(brokenQuota.status).toBe("error");
    expect(brokenQuota.message).toContain("HTTP 502");
  });

  it("reports error instead of throwing when the command cannot run or prints junk", async () => {
    const missingBinary = createCopilotQuotaProbe({
      command: ["zulv-gh-that-does-not-exist", "api", "/copilot_internal/user"],
    });
    const quota = await missingBinary.probe(target);
    expect(quota.status).toBe("error");
    expect(quota.message).toContain("GitHub CLI");

    const junk = createCopilotQuotaProbe({ command: fakeGh("not json") });
    expect((await junk.probe(target)).status).toBe("error");
  });
});
