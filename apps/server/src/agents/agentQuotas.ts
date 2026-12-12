import type { AgentQuotaList, AgentQuotaSnapshot } from "@zulv/contracts";
import {
  codexQuotaProbe,
  createQuotaRegistry,
  grokQuotaProbe,
  kiroQuotaProbe,
  opencodeQuotaProbe,
  type QuotaProbe,
  type QuotaProbeTarget,
} from "@zulv/usage/server";
import type { AgentRegistry } from "./agents.ts";

const DEFAULT_TTL_MS = 60_000;

export interface AgentQuotasOptions {
  readonly agents: AgentRegistry;
  readonly probes?: ReadonlyArray<QuotaProbe> | undefined;
  readonly ttlMs?: number | undefined;
}

export interface AgentQuotas {
  /** 能查额度的已启用 agent(不 spawn 进程):界面据此逐个查,不用等最慢的那个。 */
  targets(): ReadonlyArray<string>;
  list(options?: {
    readonly agentId?: string | undefined;
    readonly refresh?: boolean | undefined;
  }): Promise<AgentQuotaList>;
}

function targetKey(target: QuotaProbeTarget): string {
  const envEntries =
    target.env === undefined
      ? []
      : Object.entries(target.env).sort(([a], [b]) => a.localeCompare(b));
  return `${target.agentId}\0${target.provider}\0${target.command.join("\0")}\0${JSON.stringify(envEntries)}`;
}

export function createAgentQuotas({
  agents,
  probes = [codexQuotaProbe, kiroQuotaProbe, opencodeQuotaProbe, grokQuotaProbe],
  ttlMs = DEFAULT_TTL_MS,
}: AgentQuotasOptions): AgentQuotas {
  const registry = createQuotaRegistry(probes);
  const cache = new Map<string, AgentQuotaSnapshot>();
  const inflight = new Map<string, Promise<AgentQuotaSnapshot>>();

  const probeTarget = (target: QuotaProbeTarget, refresh: boolean): Promise<AgentQuotaSnapshot> => {
    const key = targetKey(target);
    const cached = cache.get(key);
    if (!refresh && cached !== undefined && Date.now() - cached.checkedAt < ttlMs) {
      return Promise.resolve(cached);
    }
    const existing = inflight.get(key);
    if (existing !== undefined) return existing;

    const task = registry
      .probe(target)
      .then((snapshot) => {
        cache.set(key, snapshot);
        return snapshot;
      })
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, task);
    return task;
  };

  return {
    targets() {
      return agents
        .quotaTargets()
        .filter((target) => registry.supports(target))
        .map((target) => target.agentId);
    },
    async list(options) {
      const requestedId = options?.agentId;
      const refresh = options?.refresh === true;
      const allTargets = agents.quotaTargets(requestedId);
      const targets =
        requestedId === undefined
          ? allTargets.filter((target) => registry.supports(target))
          : allTargets;
      const quotas = await Promise.all(targets.map((target) => probeTarget(target, refresh)));
      return { quotas };
    },
  };
}
