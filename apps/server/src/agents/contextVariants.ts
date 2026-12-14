import type { AgentModel } from "@zulv/contracts";

/**
 * 有的 agent(claude-agent-acp)不提供"上下文大小"选项,而是把 1M 版本当成另一个模型 id:
 * `opus` 和 `opus[1m]`。这里把成对的两项折成一项(上下文大小可选),选了 1M 再换成 `[1m]` 的那个 id。
 */

const VARIANT = /^(.+)\[1m\]$/i;
const VARIANT_WINDOW = 1_000_000;
/** 清单里没写基础模型的窗口时按这个算(Claude 非 1M 版本)。 */
const BASE_WINDOW = 200_000;

/** `opus[1m]` → `opus`;不是 1M 变体是 null。 */
export const contextVariantBase = (id: string): string | null => VARIANT.exec(id)?.[1] ?? null;

interface Pair {
  readonly base: AgentModel;
  readonly variant: AgentModel;
  readonly baseWindow: number;
  readonly variantWindow: number;
}

/** 清单里成对的 `X` 和 `X[1m]`(基础模型在清单里、两者窗口不一样才算),按基础模型的 id 索引。 */
function pairsOf(models: ReadonlyArray<AgentModel>): Map<string, Pair> {
  const byId = new Map(models.map((model) => [model.id, model]));
  const pairs = new Map<string, Pair>();
  for (const variant of models) {
    const baseId = contextVariantBase(variant.id);
    const base = baseId === null ? undefined : byId.get(baseId);
    if (base === undefined || pairs.has(base.id)) continue;
    const baseWindow = base.capabilities?.contextWindow ?? BASE_WINDOW;
    const variantWindow = variant.capabilities?.contextWindow ?? VARIANT_WINDOW;
    if (baseWindow < variantWindow)
      pairs.set(base.id, { base, variant, baseWindow, variantWindow });
  }
  return pairs;
}

/** 选择器用:把成对的两项折成基础模型一项,`contextWindows` 写成两档;基础模型的信息优先,缺的用 1M 版本的补。 */
export function foldContextVariants(models: ReadonlyArray<AgentModel>): AgentModel[] {
  const pairs = pairsOf(models);
  if (pairs.size === 0) return [...models];
  const folded = new Set([...pairs.values()].map((pair) => pair.variant.id));
  return models.flatMap((model) => {
    if (folded.has(model.id)) return [];
    const pair = pairs.get(model.id);
    if (pair === undefined) return [model];
    return [
      {
        ...model,
        capabilities: {
          ...(pair.variant.capabilities?.thinkingLevels === undefined
            ? {}
            : { thinkingLevels: pair.variant.capabilities.thinkingLevels }),
          ...model.capabilities,
          contextWindow: pair.baseWindow,
          contextWindows: [pair.baseWindow, pair.variantWindow],
        },
      },
    ];
  });
}

/** 折叠后被并掉的 1M 版本 id → 基础模型 id(收藏之类按 id 存的东西要跟着换)。 */
export function foldedVariantIds(models: ReadonlyArray<AgentModel>): Map<string, string> {
  return new Map([...pairsOf(models).values()].map((pair) => [pair.variant.id, pair.base.id]));
}

/**
 * 这个回合真正该用的模型 id:线程选的是折叠项(或它的 1M 版本)时,按选的上下文大小在两者之间挑;
 * 没选大小、不成对,或大小不是这两档就保持原样。
 */
export function modelForContext(
  models: ReadonlyArray<AgentModel>,
  modelId: string,
  contextWindow: number | undefined,
): string {
  if (contextWindow === undefined) return modelId;
  const pair = pairsOf(models).get(contextVariantBase(modelId) ?? modelId);
  if (pair === undefined) return modelId;
  if (contextWindow === pair.variantWindow) return pair.variant.id;
  if (contextWindow === pair.baseWindow) return pair.base.id;
  return modelId;
}
