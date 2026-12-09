import type { AgentQuotaSnapshot } from "../types.ts";

export interface QuotaProbeTarget {
  readonly agentId: string;
  readonly provider: string;
  readonly command: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>> | undefined;
}

export interface QuotaProbe {
  readonly id: string;
  readonly matches: (target: QuotaProbeTarget) => boolean;
  readonly probe: (target: QuotaProbeTarget, signal?: AbortSignal) => Promise<AgentQuotaSnapshot>;
}

export interface QuotaRegistry {
  readonly supports: (target: QuotaProbeTarget) => boolean;
  readonly probe: (target: QuotaProbeTarget, signal?: AbortSignal) => Promise<AgentQuotaSnapshot>;
}

export function createQuotaRegistry(probes: ReadonlyArray<QuotaProbe>): QuotaRegistry {
  const findProbe = (target: QuotaProbeTarget): QuotaProbe | undefined =>
    probes.find((item) => item.matches(target));

  return {
    supports: (target) => findProbe(target) !== undefined,
    probe: async (target, signal) => {
      const matched = findProbe(target);
      if (matched === undefined) {
        return {
          agentId: target.agentId,
          provider: target.provider,
          status: "unsupported",
          accountType: "unknown",
          checkedAt: Date.now(),
        };
      }
      return matched.probe(target, signal);
    },
  };
}
