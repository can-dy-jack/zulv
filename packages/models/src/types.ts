import type { MODALITIES, MODEL_KINDS, MODEL_STATUSES } from "./schema.ts";

export type Modality = (typeof MODALITIES)[number];
export type ModelKind = (typeof MODEL_KINDS)[number];
export type ModelStatus = (typeof MODEL_STATUSES)[number];

/** 美元 / 百万 token。`cacheRead` / `cacheWrite` 缺 = 没有单独的缓存价(统计时按 `input` 算)。 */
export interface ModelPrice {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

/**
 * 一个模型一行。字段不存在 = 不知道,不要当成 0 或 false。
 * 只有 `input` 和 `output` 价格都有才算有价格(`price`)。
 */
export interface ModelRow {
  /** 规整后的名字:小写,不带 `[1m]` 这样的后缀。 */
  readonly model: string;
  readonly name: string;
  /** 出这个模型的厂商(models.dev 的 canonical 前缀),不是转售平台。 */
  readonly vendor: string;
  readonly family?: string;
  readonly kind: ModelKind;
  readonly status?: ModelStatus;
  readonly contextWindow?: number;
  readonly maxOutput?: number;
  readonly input?: ReadonlyArray<Modality>;
  readonly output?: ReadonlyArray<Modality>;
  readonly reasoning?: boolean;
  readonly thinkingLevels?: ReadonlyArray<string>;
  readonly price?: ModelPrice;
  readonly releaseDate?: string;
  readonly knowledgeCutoff?: string;
}

export interface ModelData {
  readonly models: ReadonlyArray<ModelRow>;
  /** 别名:agent 报的另一种写法 → `models` 里的 `model`(都是规整后的小写)。 */
  readonly aliases: ReadonlyArray<{ readonly alias: string; readonly model: string }>;
}

export const EMPTY_MODEL_DATA: ModelData = { models: [], aliases: [] };

/** 兜底价格:模型库(models.dev)里没有第一方价格的模型,用 LiteLLM 的。 */
export interface FallbackPrice extends ModelPrice {
  readonly model: string;
}
