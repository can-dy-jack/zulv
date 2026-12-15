import type { AgentModel, Modality, ModelCapabilities, ThinkingLevel } from "@zulv/contracts";

/** 三态:没填(不知道)、是、否。 */
export type Tri = "unknown" | "yes" | "no";

/** 手动模型表单里的值,全是字符串/枚举,提交时才转成 `AgentModel`。 */
export interface ModelDraft {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly contextWindow: string;
  readonly maxOutput: string;
  /** 可选的上下文大小,逗号分隔,如 `200K, 1M`。 */
  readonly contextWindows: string;
  readonly imageInput: Tri;
  readonly imageOutput: Tri;
  readonly reasoning: Tri;
  /** 思考强度的 id,逗号或空白分隔。 */
  readonly thinkingLevels: string;
}

export const emptyDraft: ModelDraft = {
  id: "",
  name: "",
  description: "",
  contextWindow: "",
  maxOutput: "",
  contextWindows: "",
  imageInput: "unknown",
  imageOutput: "unknown",
  reasoning: "unknown",
  thinkingLevels: "",
};

const UNITS: Record<string, number> = { "": 1, k: 1000, m: 1_000_000 };

/** `200K`、`1.5M`、`128,000`、`131072` → token 数;空串是 undefined,写错是 null。 */
export function parseTokens(text: string): number | undefined | null {
  const trimmed = text.trim().replace(/[,，\s]/g, "");
  if (trimmed === "") return undefined;
  const match = /^(\d+(?:\.\d+)?)([kKmM]?)$/.exec(trimmed);
  if (match === null) return null;
  const value = Math.round(Number(match[1]) * UNITS[match[2]!.toLowerCase()]!);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** token 数写回表单:整千写成 `200K` / `1M`,其余原样,再解析不会变。 */
const tokenText = (value: number): string =>
  value % 1_000_000 === 0
    ? `${value / 1_000_000}M`
    : value % 1000 === 0
      ? `${value / 1000}K`
      : String(value);

/** 只留下手动填的能力:去掉 models.dev 估算出来的字段,别把估算当成用户填的存下去。 */
function ownCapabilities(model: AgentModel): ModelCapabilities | undefined {
  const caps = model.capabilities;
  if (caps === undefined) return undefined;
  const estimated = new Set(model.estimatedFields ?? []);
  const own = Object.fromEntries(Object.entries(caps).filter(([key]) => !estimated.has(key)));
  return Object.keys(own).length === 0 ? undefined : (own as ModelCapabilities);
}

/** 存回服务端的形态:没有估算字段和估算标记。 */
export function ownModel(model: AgentModel): AgentModel {
  const {
    capabilities: _caps,
    capabilitiesEstimated: _flag,
    estimatedFields: _fields,
    fusion: _fusion,
    ...rest
  } = model;
  const capabilities = ownCapabilities(model);
  return capabilities === undefined ? rest : { ...rest, capabilities };
}

const triOf = (list: ReadonlyArray<Modality> | undefined, modality: Modality): Tri =>
  list === undefined ? "unknown" : list.includes(modality) ? "yes" : "no";

export function draftFromModel(model: AgentModel): ModelDraft {
  const caps = ownCapabilities(model);
  return {
    id: model.id,
    name: model.name === model.id ? "" : model.name,
    description: model.description ?? "",
    contextWindow: caps?.contextWindow === undefined ? "" : tokenText(caps.contextWindow),
    maxOutput: caps?.maxOutput === undefined ? "" : tokenText(caps.maxOutput),
    contextWindows: (caps?.contextWindows ?? []).map(tokenText).join(", "),
    imageInput: triOf(caps?.input, "image"),
    imageOutput: triOf(caps?.output, "image"),
    reasoning: caps?.reasoning === undefined ? "unknown" : caps.reasoning ? "yes" : "no",
    thinkingLevels: (caps?.thinkingLevels ?? []).map((level) => level.id).join(", "),
  };
}

/** 改一种模态:没动(三态和原来一样)就原样保留,其余模态不受影响;选"不知道"就整项不写。 */
function withModality(
  list: ReadonlyArray<Modality> | undefined,
  modality: Modality,
  tri: Tri,
): Modality[] | undefined {
  if (tri === triOf(list, modality)) return list === undefined ? undefined : [...list];
  if (tri === "unknown") return undefined;
  const rest = (list ?? ["text"]).filter((entry) => entry !== modality);
  return tri === "yes" ? [...rest, modality] : rest;
}

export type DraftResult =
  | { readonly ok: true; readonly model: AgentModel }
  | { readonly ok: false; readonly field: "contextWindow" | "maxOutput" | "contextWindows" };

/**
 * 表单转模型。`original` 是编辑前的模型:表单里没有的能力(默认思考强度、思考强度的显示名)沿用它自己填过的值。
 */
export function modelFromDraft(draft: ModelDraft, original?: AgentModel): DraftResult {
  const id = draft.id.trim();
  const contextWindow = parseTokens(draft.contextWindow);
  if (contextWindow === null) return { ok: false, field: "contextWindow" };
  const maxOutput = parseTokens(draft.maxOutput);
  if (maxOutput === null) return { ok: false, field: "maxOutput" };

  const sizes = draft.contextWindows.split(/[,，;；\s]+/).filter((item) => item !== "");
  const contextWindows = sizes.map(parseTokens);
  if (contextWindows.some((size) => typeof size !== "number"))
    return { ok: false, field: "contextWindows" };
  const sortedSizes = [...new Set(contextWindows as number[])].sort((a, b) => a - b);

  const before = original === undefined ? undefined : ownCapabilities(original);
  const previousLevels = new Map((before?.thinkingLevels ?? []).map((level) => [level.id, level]));
  const levelIds = [
    ...new Set(draft.thinkingLevels.split(/[,，\s]+/).filter((item) => item !== "")),
  ];
  const levels: ThinkingLevel[] = levelIds.map(
    (levelId) => previousLevels.get(levelId) ?? { id: levelId },
  );
  const input = withModality(before?.input, "image", draft.imageInput);
  const output = withModality(before?.output, "image", draft.imageOutput);

  const {
    contextWindow: _c,
    maxOutput: _m,
    contextWindows: _w,
    input: _i,
    output: _o,
    reasoning: _r,
    thinkingLevels: _t,
    defaultThinkingLevel,
    ...kept
  } = before ?? {};
  const capabilities: ModelCapabilities = {
    ...kept,
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutput === undefined ? {} : { maxOutput }),
    ...(sortedSizes.length === 0 ? {} : { contextWindows: sortedSizes }),
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(draft.reasoning === "unknown" ? {} : { reasoning: draft.reasoning === "yes" }),
    ...(levels.length === 0
      ? {}
      : {
          thinkingLevels: levels,
          ...(defaultThinkingLevel !== undefined && levelIds.includes(defaultThinkingLevel)
            ? { defaultThinkingLevel }
            : {}),
        }),
  };
  const name = draft.name.trim();
  const description = draft.description.trim();
  return {
    ok: true,
    model: {
      id,
      name: name === "" ? id : name,
      ...(description === "" ? {} : { description }),
      ...(Object.keys(capabilities).length === 0 ? {} : { capabilities }),
    },
  };
}
