import type { QuotaProbe, QuotaProbeTarget } from "@zulv/usage/server";
import { describe, expect, it } from "vite-plus/test";
import { createAgentQuotas } from "./agentQuotas.ts";
import type { AgentRegistry } from "./agents.ts";

const target = (agentId: string, provider = agentId): QuotaProbeTarget => ({
  agentId,
  provider,
  command: [provider],
});

const probeFor = (provider: string, delayMs = 0): QuotaProbe => ({
  id: provider,
  matches: (item) => item.provider === provider,
  probe: async (item) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      agentId: item.agentId,
      provider: item.provider,
      status: "ok",
      accountType: "unknown",
      checkedAt: Date.now(),
    };
  },
});

const agentsWith = (targets: ReadonlyArray<QuotaProbeTarget>) =>
  ({
    quotaTargets: (agentId?: string) =>
      targets.filter((item) => agentId === undefined || item.agentId === agentId),
  }) as unknown as AgentRegistry;

describe("agent quotas", () => {
  it("lists only the agents a probe can answer for, without running any probe", () => {
    let probed = 0;
    const quotas = createAgentQuotas({
      agents: agentsWith([target("codex"), target("claude"), target("work", "kiro")]),
      probes: [
        { ...probeFor("codex"), probe: () => ((probed += 1), Promise.reject(new Error("no"))) },
        probeFor("kiro"),
      ],
    });
    expect(quotas.targets()).toEqual(["codex", "work"]);
    expect(probed).toBe(0);
  });

  it("answers one agent at a time, so a slow probe does not hold back a fast one", async () => {
    const quotas = createAgentQuotas({
      agents: agentsWith([target("slow"), target("fast")]),
      probes: [probeFor("slow", 400), probeFor("fast")],
    });
    const started = Date.now();
    const fast = await quotas.list({ agentId: "fast" });
    expect(Date.now() - started).toBeLessThan(300);
    expect(fast.quotas.map((item) => item.agentId)).toEqual(["fast"]);
    expect((await quotas.list({ agentId: "slow" })).quotas.map((item) => item.agentId)).toEqual([
      "slow",
    ]);
  });
});
