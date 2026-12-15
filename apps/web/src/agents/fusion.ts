import type { AgentModel } from "@zulv/contracts";

/** 折成一项之后显示的名字(Fusion 是 Devin 的产品名,不翻译)。 */
export const FUSION_LABEL = "Fusion";

/** 带 `fusion` 字段的模型:"主模型 + 副模型"的组合。 */
export const isFusionModel = (model: AgentModel | undefined): model is FusionModel =>
  model?.fusion !== undefined;

export type FusionModel = AgentModel & { readonly fusion: NonNullable<AgentModel["fusion"]> };

/** 弹窗里的两列:主模型、副模型各自去重(保持清单里第一次出现的先后),再加"哪两个搭得上"。 */
export interface FusionAxes {
  readonly mains: ReadonlyArray<string>;
  readonly sidekicks: ReadonlyArray<string>;
  /** 这一对搭配对应的模型;没有就是这个组合不存在。 */
  readonly modelOf: (main: string, sidekick: string) => FusionModel | undefined;
  /** 选了这个主模型,哪些副模型能搭。 */
  readonly sidekicksOf: (main: string) => ReadonlyArray<string>;
}

const pairKey = (main: string, sidekick: string) => `${main}\u0000${sidekick}`;

export function fusionAxes(combos: ReadonlyArray<FusionModel>): FusionAxes {
  const mains: string[] = [];
  const sidekicks: string[] = [];
  const byPair = new Map<string, FusionModel>();
  const bySide = new Map<string, string[]>();
  for (const combo of combos) {
    const { main, sidekick } = combo.fusion;
    if (!mains.includes(main)) mains.push(main);
    if (!sidekicks.includes(sidekick)) sidekicks.push(sidekick);
    byPair.set(pairKey(main, sidekick), combo);
    bySide.set(main, [...(bySide.get(main) ?? []), sidekick]);
  }
  return {
    mains,
    sidekicks,
    modelOf: (main, sidekick) => byPair.get(pairKey(main, sidekick)),
    sidekicksOf: (main) => bySide.get(main) ?? [],
  };
}

/**
 * 打开弹窗时两列的预选:当前就是其中一个组合就停在它上面,否则停在第一个组合。
 * `combos` 为空时没有可选的,返回 null。
 */
export function initialFusionPick(
  combos: ReadonlyArray<FusionModel>,
  currentModelId: string | null,
): { readonly main: string; readonly sidekick: string } | null {
  const pick = combos.find((combo) => combo.id === currentModelId) ?? combos[0];
  return pick === undefined ? null : pick.fusion;
}

/** 换了主模型之后副模型怎么办:原来选的副模型还能搭就不动,不能搭就落到这个主模型的第一个副模型。 */
export function sidekickAfterMainChange(
  axes: FusionAxes,
  main: string,
  sidekick: string,
): string | null {
  const available = axes.sidekicksOf(main);
  return available.includes(sidekick) ? sidekick : (available[0] ?? null);
}
