import type { AgentQuotaSnapshot, QuotaMethod } from "../types.ts";

export interface QuotaProbeTarget {
  readonly agentId: string;
  readonly provider: string;
  readonly command: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>> | undefined;
}

/** 成本高的取数方式(慢、要起完整的程序):不自动查,由用户在界面里手动触发;结果缓存得久一些。 */
export interface HeavyQuotaProbe {
  readonly method: QuotaMethod;
  readonly cacheMs: number;
}

export interface QuotaProbe {
  readonly id: string;
  /** 有它就是"重"的探测(见 `HeavyQuotaProbe`);没有就是轻量的,界面打开时自动查。 */
  readonly heavy?: HeavyQuotaProbe;
  readonly matches: (target: QuotaProbeTarget) => boolean;
  readonly probe: (target: QuotaProbeTarget, signal?: AbortSignal) => Promise<AgentQuotaSnapshot>;
}

export interface QuotaRegistry {
  readonly supports: (target: QuotaProbeTarget) => boolean;
  /** 这个目标的探测是重的就返回它的取数方式和缓存时长,轻量的或没有探测的返回 null。 */
  readonly heavy: (target: QuotaProbeTarget) => HeavyQuotaProbe | null;
  readonly probe: (target: QuotaProbeTarget, signal?: AbortSignal) => Promise<AgentQuotaSnapshot>;
}

export function createQuotaRegistry(probes: ReadonlyArray<QuotaProbe>): QuotaRegistry {
  const findProbe = (target: QuotaProbeTarget): QuotaProbe | undefined =>
    probes.find((item) => item.matches(target));

  return {
    supports: (target) => findProbe(target) !== undefined,
    heavy: (target) => findProbe(target)?.heavy ?? null,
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
