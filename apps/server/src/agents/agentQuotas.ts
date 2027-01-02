import type {
  AgentCheckinResult,
  AgentQuotaList,
  AgentQuotaSnapshot,
  QuotaMethod,
} from "@zulv/contracts";
import {
  antigravityQuotaProbe,
  claudeQuotaProbe,
  clineQuotaProbe,
  codebuddyQuotaProbe,
  codexQuotaProbe,
  copilotQuotaProbe,
  createCommandCodeQuotaProbe,
  createDevinQuotaProbe,
  createFactoryQuotaProbe,
  createQuotaRegistry,
  deepseekQuotaProbe,
  glmQuotaProbe,
  grokQuotaProbe,
  junieQuotaProbe,
  kiroQuotaProbe,
  kiloQuotaProbe,
  kimiQuotaProbe,
  minimaxQuotaProbe,
  ompQuotaProbe,
  opencodeQuotaProbe,
  qoderQuotaProbe,
  radiusQuotaProbe,
  vibeQuotaProbe,
  type QuotaProbe,
  type QuotaProbeTarget,
  type SpawnQuotaPty,
} from "@zulv/usage/server";
import { defaultSpawnPty } from "./agentAuth.ts";
import type { AgentRegistry } from "./agents.ts";

const DEFAULT_TTL_MS = 60_000;

export interface AgentQuotasOptions {
  readonly agents: AgentRegistry;
  readonly probes?: ReadonlyArray<QuotaProbe> | undefined;
  readonly ttlMs?: number | undefined;
  /** 重探测(读终端界面)用的伪终端;默认 node-pty,测试注入假的。只在没传 `probes` 时用。 */
  readonly spawnPty?: SpawnQuotaPty | undefined;
}

export interface AgentQuotas {
  /** 轻量探测、能查额度的已启用 agent(不 spawn 进程):界面据此逐个自动查,不用等最慢的那个。 */
  targets(): ReadonlyArray<string>;
  /** 重探测(慢、要起完整的程序)的 agent 和取数方式:不自动查,界面单独列出、由用户手动触发。 */
  heavyTargets(): ReadonlyArray<{ readonly agentId: string; readonly method: QuotaMethod }>;
  list(options?: {
    readonly agentId?: string | undefined;
    readonly refresh?: boolean | undefined;
  }): Promise<AgentQuotaList>;
  /** 领取这个 agent 今天的签到点数(会改账号状态);不支持签到或领取失败时抛错。 */
  claimCheckin(agentId: string): Promise<AgentCheckinResult>;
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
  spawnPty = defaultSpawnPty,
  probes = [
    codexQuotaProbe,
    claudeQuotaProbe,
    codebuddyQuotaProbe,
    copilotQuotaProbe,
    kiroQuotaProbe,
    kiloQuotaProbe,
    kimiQuotaProbe,
    opencodeQuotaProbe,
    ompQuotaProbe,
    grokQuotaProbe,
    junieQuotaProbe,
    deepseekQuotaProbe,
    glmQuotaProbe,
    clineQuotaProbe,
    minimaxQuotaProbe,
    qoderQuotaProbe,
    radiusQuotaProbe,
    antigravityQuotaProbe,
    vibeQuotaProbe,
    createDevinQuotaProbe({ spawnPty }),
    createCommandCodeQuotaProbe({ spawnPty }),
    createFactoryQuotaProbe({ spawnPty }),
  ],
  ttlMs = DEFAULT_TTL_MS,
}: AgentQuotasOptions): AgentQuotas {
  const registry = createQuotaRegistry(probes);
  const cache = new Map<string, AgentQuotaSnapshot>();
  const inflight = new Map<string, Promise<AgentQuotaSnapshot>>();

  const probeTarget = (target: QuotaProbeTarget, refresh: boolean): Promise<AgentQuotaSnapshot> => {
    const key = targetKey(target);
    const cached = cache.get(key);
    // 重探测很贵,结果留得久一些
    const keepMs = registry.heavy(target)?.cacheMs ?? ttlMs;
    if (!refresh && cached !== undefined && Date.now() - cached.checkedAt < keepMs) {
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
        .filter((target) => registry.supports(target) && registry.heavy(target) === null)
        .map((target) => target.agentId);
    },
    heavyTargets() {
      return agents.quotaTargets().flatMap((target) => {
        const heavy = registry.heavy(target);
        return heavy === null ? [] : [{ agentId: target.agentId, method: heavy.method }];
      });
    },
    async list(options) {
      const requestedId = options?.agentId;
      const refresh = options?.refresh === true;
      const allTargets = agents.quotaTargets(requestedId);
      // 不指定 agent 时只查轻量的;重探测只在被点名(用户手动触发)时才跑
      const targets =
        requestedId === undefined
          ? allTargets.filter(
              (target) => registry.supports(target) && registry.heavy(target) === null,
            )
          : allTargets;
      const quotas = await Promise.all(targets.map((target) => probeTarget(target, refresh)));
      return { quotas };
    },
    async claimCheckin(agentId) {
      const [target] = agents.quotaTargets(agentId);
      const claim = target === undefined ? null : registry.checkin(target);
      if (target === undefined || claim === null)
        throw new Error("This agent does not support daily check-in.");
      const result = await claim;
      // 签到状态变了:丢掉缓存的额度快照,下一次查询拿到新的
      cache.delete(targetKey(target));
      return { agentId, ...result };
    },
  };
}
