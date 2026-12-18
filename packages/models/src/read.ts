import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { MODALITIES, MODEL_KINDS, MODEL_STATUSES, MODELS_SCHEMA_VERSION } from "./schema.ts";
import type { Modality, ModelData, ModelKind, ModelRow, ModelStatus } from "./types.ts";

/** 开发时(从源码跑)模型库的位置;打包后的位置由服务端的入口决定(见 `apps/server/src/main.ts`)。 */
export const defaultModelsPath = (): string =>
  fileURLToPath(new URL("../data/models.sqlite", import.meta.url));

type Raw = Record<string, unknown>;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;
const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
const price = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

function jsonArray(value: unknown): unknown[] | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function jsonValue(value: unknown): unknown {
  if (typeof value !== "string") return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

const oneOf = <T extends string>(list: ReadonlyArray<T>, value: unknown): T | undefined =>
  list.find((item) => item === value);

/** 一行转成 `ModelRow`;缺名字、厂商的行(手改的库里才会有)是 undefined。写坏的字段当作不知道。 */
function toRow(raw: Raw): ModelRow | undefined {
  const model = text(raw["model"]);
  const name = text(raw["name"]);
  const vendor = text(raw["vendor"]);
  if (model === undefined || name === undefined || vendor === undefined) return undefined;
  const modalities = (value: unknown): Modality[] | undefined => {
    const list = jsonArray(value)?.filter(
      (item): item is Modality => oneOf(MODALITIES, item) !== undefined,
    );
    return list === undefined ? undefined : [...new Set(list)];
  };
  const windows = jsonArray(raw["context_windows"])?.filter(
    (item): item is number => positive(item) !== undefined,
  );
  const levels = jsonArray(raw["thinking_levels"])?.filter(
    (item): item is string => typeof item === "string" && item !== "",
  );
  const input = price(raw["input_price"]);
  const output = price(raw["output_price"]);
  const cacheRead = price(raw["cache_read_price"]);
  const cacheWrite = price(raw["cache_write_price"]);
  const reasoning = raw["reasoning"] === 1 ? true : raw["reasoning"] === 0 ? false : undefined;
  const pricing = jsonValue(raw["pricing_json"]);
  const status: ModelStatus | undefined = oneOf(MODEL_STATUSES, raw["status"]);
  const kind: ModelKind = oneOf(MODEL_KINDS, raw["kind"]) ?? "other";
  const family = text(raw["family"]);
  const contextWindow = positive(raw["context_window"]);
  const maxOutput = positive(raw["max_output"]);
  const inputModalities = modalities(raw["input_modalities"]);
  const outputModalities = modalities(raw["output_modalities"]);
  const releaseDate = text(raw["release_date"]);
  const knowledgeCutoff = text(raw["knowledge_cutoff"]);
  const source = text(raw["source"]);
  const sourceUrl = text(raw["source_url"]);
  const note = text(raw["note"]);
  const verifiedAt = text(raw["verified_at"]);
  return {
    model,
    name,
    vendor,
    kind,
    ...(family === undefined ? {} : { family }),
    ...(status === undefined ? {} : { status }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutput === undefined ? {} : { maxOutput }),
    ...(windows === undefined || windows.length === 0 ? {} : { contextWindows: windows }),
    ...(inputModalities === undefined ? {} : { input: inputModalities }),
    ...(outputModalities === undefined ? {} : { output: outputModalities }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(levels === undefined || levels.length === 0 ? {} : { thinkingLevels: levels }),
    ...(input === undefined || output === undefined
      ? {}
      : {
          price: {
            input,
            output,
            ...(cacheRead === undefined ? {} : { cacheRead }),
            ...(cacheWrite === undefined ? {} : { cacheWrite }),
          },
        }),
    ...(pricing === undefined || pricing === null ? {} : { pricing }),
    ...(releaseDate === undefined ? {} : { releaseDate }),
    ...(knowledgeCutoff === undefined ? {} : { knowledgeCutoff }),
    ...(source === undefined ? {} : { source }),
    ...(sourceUrl === undefined ? {} : { sourceUrl }),
    ...(note === undefined ? {} : { note }),
    ...(verifiedAt === undefined ? {} : { verifiedAt }),
  };
}

/**
 * 只读地读整份模型库(几百行,一次读完放内存)。文件不存在、结构版本对不上或读不了就抛错,
 * 由调用方决定怎么降级;单行写坏了只丢那一行。
 */
export function readModelData(path: string): ModelData {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const version = (
      db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get() as
        | { value: string }
        | undefined
    )?.value;
    if (Number(version) !== MODELS_SCHEMA_VERSION)
      throw new Error(
        `model database schema version ${version ?? "(none)"} is not the supported ${MODELS_SCHEMA_VERSION}`,
      );
    const models = (db.prepare("SELECT * FROM models ORDER BY model").all() as Raw[])
      .map(toRow)
      .filter((row): row is ModelRow => row !== undefined);
    const known = new Set(models.map((row) => row.model));
    const aliases = (
      db.prepare("SELECT alias, model FROM model_aliases ORDER BY alias").all() as Raw[]
    ).flatMap((row) => {
      const alias = text(row["alias"]);
      const model = text(row["model"]);
      return alias !== undefined && model !== undefined && known.has(model)
        ? [{ alias, model }]
        : [];
    });
    return { models, aliases };
  } finally {
    db.close();
  }
}
