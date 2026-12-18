import { describe, expect, it } from "vite-plus/test";
import { aggregateTokenUsage, emptyTokenUsageTotals } from "./aggregate.ts";
import { createQuotaRegistry } from "./server/probe.ts";
import { codexQuotaProbe } from "./server/providers/codex.ts";
import { testPricing } from "./testPricing.ts";
import type { TokenUsageRecord } from "./types.ts";

describe("aggregateTokenUsage", () => {
  it("returns zeroed totals and empty groups for empty input", () => {
    expect(aggregateTokenUsage([])).toEqual({
      totals: emptyTokenUsageTotals(),
      byDate: [],
      byAgent: [],
      byModel: [],
      byProject: [],
    });
  });

  it("aggregates totals, groups by date/agent/model/project, and resolves cost", () => {
    const day1 = Date.UTC(2026, 11, 8, 10, 0, 0);
    const day2 = Date.UTC(2026, 11, 9, 14, 0, 0);

    const records: ReadonlyArray<TokenUsageRecord> = [
      {
        timestamp: day2,
        agentId: "codex",
        provider: "codex",
        model: "gpt-5",
        projectId: "proj-a",
        inputTokens: 1_000_000,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 100_000,
      },
      {
        timestamp: day1,
        agentId: "claude",
        provider: "claude",
        model: "claude-sonnet-4-20250514",
        projectId: "proj-b",
        inputTokens: 500_000,
        cachedInputTokens: 1_000_000,
        cacheWriteInputTokens: 0,
        outputTokens: 200_000,
      },
      {
        timestamp: day2,
        agentId: "custom",
        provider: "openai",
        model: "unknown-model",
        inputTokens: 10_000,
        cachedInputTokens: 0,
        cacheWriteInputTokens: 0,
        outputTokens: 5_000,
        costUsd: 0.42,
      },
    ];

    const summary = aggregateTokenUsage(records, { resolvePricing: testPricing });

    expect(summary.totals.turns).toBe(3);
    expect(summary.totals.inputTokens).toBe(1_510_000);
    expect(summary.totals.cachedInputTokens).toBe(1_000_000);
    expect(summary.totals.outputTokens).toBe(305_000);
    expect(summary.totals.totalTokens).toBe(2_815_000);
    // gpt-5: 1.25 + 1.0 = 2.25; claude-sonnet-4: 1.5 + 0.3 + 3.0 = 4.8; explicit: 0.42 => 7.47
    expect(summary.totals.costUsd).toBeCloseTo(7.47, 6);

    // byDate is sorted ascending
    expect(summary.byDate.map((item) => item.date)).toEqual(["2026-12-08", "2026-12-09"]);
    expect(summary.byDate[0]?.totalTokens).toBe(1_700_000);
    expect(summary.byDate[1]?.totalTokens).toBe(1_115_000);

    // byAgent / byModel / byProject sorted descending by totalTokens
    expect(summary.byAgent.map((item) => item.agentId)).toEqual(["claude", "codex", "custom"]);
    expect(summary.byModel.map((item) => item.model)).toEqual([
      "claude-sonnet-4-20250514",
      "gpt-5",
      "unknown-model",
    ]);
    // record without projectId is skipped from byProject
    expect(summary.byProject.map((item) => item.projectId)).toEqual(["proj-b", "proj-a"]);
  });
});

describe("createQuotaRegistry", () => {
  it("matches codex targets and falls back to unsupported for unknown providers", async () => {
    const stubCodexProbe = {
      ...codexQuotaProbe,
      probe: async (target: { readonly agentId: string; readonly provider: string }) => ({
        agentId: target.agentId,
        provider: target.provider,
        status: "ok" as const,
        accountType: "subscription" as const,
        checkedAt: 123,
      }),
    };
    const registry = createQuotaRegistry([stubCodexProbe]);

    const codexTarget = {
      agentId: "codex",
      provider: "codex",
      command: ["codex-acp"],
    };
    const codexByCommandTarget = {
      agentId: "codex-custom",
      provider: "custom",
      command: ["/usr/local/bin/codex-acp"],
    };
    const otherTarget = {
      agentId: "demo",
      provider: "demo",
      command: ["node", "demo.js"],
    };

    expect(registry.supports(codexTarget)).toBe(true);
    expect(registry.supports(codexByCommandTarget)).toBe(true);
    expect(registry.supports(otherTarget)).toBe(false);

    const codexSnapshot = await registry.probe(codexTarget);
    expect(codexSnapshot.agentId).toBe("codex");
    expect(codexSnapshot.status).toBe("ok");

    const otherSnapshot = await registry.probe(otherTarget);
    expect(otherSnapshot.agentId).toBe("demo");
    expect(otherSnapshot.status).toBe("unsupported");
    expect(otherSnapshot.message).toBeUndefined();
  });
});
