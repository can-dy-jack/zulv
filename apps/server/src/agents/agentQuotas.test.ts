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

  describe("check-in", () => {
    it("claims through the matching probe and drops the cached snapshot", async () => {
      let probed = 0;
      const quotas = createAgentQuotas({
        agents: agentsWith([target("work", "buddy")]),
        probes: [
          {
            ...probeFor("buddy"),
            probe: async (item) => {
              probed += 1;
              return {
                agentId: item.agentId,
                provider: item.provider,
                status: "ok",
                accountType: "unknown",
                checkedAt: Date.now(),
              };
            },
            checkin: async () => ({ outcome: "claimed", credit: 100 }),
          },
        ],
      });
      await quotas.list({ agentId: "work" });
      await quotas.list({ agentId: "work" });
      expect(probed).toBe(1);
      expect(await quotas.claimCheckin("work")).toEqual({
        agentId: "work",
        outcome: "claimed",
        credit: 100,
      });
      await quotas.list({ agentId: "work" });
      expect(probed).toBe(2);
    });

    it("rejects agents without a check-in and unknown agents", async () => {
      const quotas = createAgentQuotas({
        agents: agentsWith([target("codex")]),
        probes: [probeFor("codex")],
      });
      await expect(quotas.claimCheckin("codex")).rejects.toThrow("does not support");
      await expect(quotas.claimCheckin("nope")).rejects.toThrow("does not support");
    });
  });

  describe("heavy probes", () => {
    const heavyProbe = (
      provider: string,
      counter: { calls: number },
      cacheMs = 60_000,
    ): QuotaProbe => ({
      ...probeFor(provider),
      heavy: { method: "terminalScreen", cacheMs },
      probe: async (item) => {
        counter.calls += 1;
        return {
          agentId: item.agentId,
          provider: item.provider,
          status: "ok",
          accountType: "unknown",
          checkedAt: Date.now(),
        };
      },
    });

    it("keeps heavy agents out of the automatic list and reports them with their method", () => {
      const quotas = createAgentQuotas({
        agents: agentsWith([target("codex"), target("devin")]),
        probes: [probeFor("codex"), heavyProbe("devin", { calls: 0 })],
      });
      expect(quotas.targets()).toEqual(["codex"]);
      expect(quotas.heavyTargets()).toEqual([{ agentId: "devin", method: "terminalScreen" }]);
    });

    it("never runs a heavy probe unless that agent is asked for by name", async () => {
      const counter = { calls: 0 };
      const quotas = createAgentQuotas({
        agents: agentsWith([target("codex"), target("devin")]),
        probes: [probeFor("codex"), heavyProbe("devin", counter)],
      });
      expect((await quotas.list()).quotas.map((item) => item.agentId)).toEqual(["codex"]);
      expect(counter.calls).toBe(0);
      expect((await quotas.list({ agentId: "devin" })).quotas.map((item) => item.agentId)).toEqual([
        "devin",
      ]);
      expect(counter.calls).toBe(1);
    });

    it("keeps a heavy result for its own, longer cache time unless a refresh is asked for", async () => {
      const counter = { calls: 0 };
      const quotas = createAgentQuotas({
        agents: agentsWith([target("devin")]),
        probes: [heavyProbe("devin", counter, 60_000)],
        ttlMs: 1,
      });
      await quotas.list({ agentId: "devin" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      await quotas.list({ agentId: "devin" });
      expect(counter.calls).toBe(1);
      await quotas.list({ agentId: "devin", refresh: true });
      expect(counter.calls).toBe(2);
    });
  });
});
