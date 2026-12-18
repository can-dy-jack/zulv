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
 * `models` 表的一行。库里的 NULL(不知道)在这里是字段不存在,不要当成 0 或 false。
 * 只有 `input` 和 `output` 价格都有才算有价格(`price`)。
 */
export interface ModelRow {
  readonly model: string;
  readonly name: string;
  readonly vendor: string;
  readonly family?: string;
  readonly kind: ModelKind;
  readonly status?: ModelStatus;
  readonly contextWindow?: number;
  readonly maxOutput?: number;
  readonly contextWindows?: ReadonlyArray<number>;
  readonly input?: ReadonlyArray<Modality>;
  readonly output?: ReadonlyArray<Modality>;
  readonly reasoning?: boolean;
  readonly thinkingLevels?: ReadonlyArray<string>;
  readonly price?: ModelPrice;
  /** 不按 token 计价的价格(按张、按秒……),自由格式,只作记录。 */
  readonly pricing?: unknown;
  readonly releaseDate?: string;
  readonly knowledgeCutoff?: string;
  readonly source?: string;
  readonly sourceUrl?: string;
  readonly note?: string;
  readonly verifiedAt?: string;
}

export interface ModelData {
  readonly models: ReadonlyArray<ModelRow>;
  readonly aliases: ReadonlyArray<{ readonly alias: string; readonly model: string }>;
}

export const EMPTY_MODEL_DATA: ModelData = { models: [], aliases: [] };
