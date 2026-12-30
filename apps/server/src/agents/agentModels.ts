import type {
  AgentModel,
  AgentModelState,
  Modality,
  ModelAllowance,
  ModelCapabilities,
  ModelPricing,
  ThinkingLevel,
} from "@zulv/contracts";
import type { ModelCatalog } from "@zulv/provider-core/server/adapter";
import { nowIso, type Db } from "../persistence/db.ts";
import { foldContextVariants, foldedVariantIds } from "./contextVariants.ts";
import { catalogCapabilities, type CatalogIndex } from "./modelCatalog.ts";

const MAX_MODELS = 1024;
const MAX_ID_LENGTH = 512;
const MAX_NAME_LENGTH = 256;
const MAX_DESCRIPTION_LENGTH = 1024;
const MAX_THINKING_LEVELS = 16;
const MAX_LEVEL_ID_LENGTH = 64;
const MAX_LEVEL_TEXT_LENGTH = 256;
const MODALITIES: ReadonlySet<string> = new Set(["text", "image", "audio", "video", "pdf"]);

interface Row {
  fetched_json: string | null;
  fetched_at: string | null;
  hidden_json: string;
  custom_json: string;
  favorites_json: string;
  order_json: string;
  learned_json: string;
  account_plan: string | null;
}

/** 用过之后学到的每个模型的能力。 */
type Learned = Record<
  string,
  {
    thinkingLevels?: ThinkingLevel[];
    contextWindows?: number[];
    ultracode?: boolean;
    speeds?: ThinkingLevel[];
  }
>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;

const modalitiesOf = (value: unknown): Modality[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const list = [...new Set(value.filter((item): item is Modality => MODALITIES.has(String(item))))];
  return list.length === 0 ? undefined : list;
};

function thinkingLevelsOf(value: unknown): ThinkingLevel[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const levels: ThinkingLevel[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry["id"] !== "string") continue;
    const id = entry["id"].trim();
    if (id === "" || id.length > MAX_LEVEL_ID_LENGTH || seen.has(id)) continue;
    seen.add(id);
    const name =
      typeof entry["name"] === "string" ? entry["name"].trim().slice(0, MAX_LEVEL_TEXT_LENGTH) : "";
    const description =
      typeof entry["description"] === "string"
        ? entry["description"].trim().slice(0, MAX_LEVEL_TEXT_LENGTH)
        : "";
    levels.push({
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
    });
    if (levels.length === MAX_THINKING_LEVELS) break;
  }
  return levels;
}

const MAX_CONTEXT_WINDOWS = 8;

const contextWindowsOf = (value: unknown): number[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const sizes = [...new Set(value.flatMap((entry) => positiveInt(entry) ?? []))]
    .sort((a, b) => a - b)
    .slice(0, MAX_CONTEXT_WINDOWS);
  return sizes.length === 0 ? undefined : sizes;
};

/** 清洗 agent 上报(或存下)的能力:数值取正整数,列表去重限长;什么都没有就是 undefined。 */
export function sanitizeCapabilities(raw: unknown): ModelCapabilities | undefined {
  if (!isRecord(raw)) return undefined;
  const contextWindow = positiveInt(raw["contextWindow"]);
  const maxOutput = positiveInt(raw["maxOutput"]);
  const input = modalitiesOf(raw["input"]);
  const output = modalitiesOf(raw["output"]);
  const thinkingLevels = thinkingLevelsOf(raw["thinkingLevels"]);
  const speeds = thinkingLevelsOf(raw["speeds"]);
  const contextWindows = contextWindowsOf(raw["contextWindows"]);
  const defaultLevel =
    typeof raw["defaultThinkingLevel"] === "string"
      ? raw["defaultThinkingLevel"].trim().slice(0, MAX_LEVEL_ID_LENGTH)
      : "";
  const result: ModelCapabilities = {
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxOutput === undefined ? {} : { maxOutput }),
    ...(input === undefined ? {} : { input }),
    ...(output === undefined ? {} : { output }),
    ...(typeof raw["reasoning"] === "boolean" ? { reasoning: raw["reasoning"] } : {}),
    ...(contextWindows === undefined ? {} : { contextWindows }),
    ...(thinkingLevels === undefined ? {} : { thinkingLevels }),
    ...(defaultLevel ? { defaultThinkingLevel: defaultLevel } : {}),
    ...(typeof raw["ultracode"] === "boolean" ? { ultracode: raw["ultracode"] } : {}),
    ...(speeds === undefined || speeds.length === 0 ? {} : { speeds }),
  };
  return Object.keys(result).length === 0 ? undefined : result;
}

const CAPABILITY_KEYS = [
  "contextWindows",
  "contextWindow",
  "maxOutput",
  "input",
  "output",
  "reasoning",
  "thinkingLevels",
  "defaultThinkingLevel",
  "ultracode",
  "speeds",
] as const satisfies ReadonlyArray<keyof ModelCapabilities>;

/** 逐字段合并:agent 上报(含规则从模型元数据补的) > 用过之后学到的 > 模型库(思考强度例外,见下);有字段取自模型库就标成估算。 */
export function mergeCapabilities(
  reported: ModelCapabilities | undefined,
  learned: ModelCapabilities | undefined,
  catalog: ModelCapabilities | undefined,
): {
  capabilities?: ModelCapabilities;
  capabilitiesEstimated?: true;
  estimatedFields?: string[];
} {
  const merged: Record<string, unknown> = {};
  const estimated: string[] = [];
  for (const key of CAPABILITY_KEYS) {
    // 思考强度和可选的上下文大小以最近在会话里读到的为准(读取模型清单时只看得到当时的当前模型)
    const value =
      key === "thinkingLevels" ||
      key === "contextWindows" ||
      key === "ultracode" ||
      key === "speeds"
        ? (learned?.[key] ?? reported?.[key])
        : (reported?.[key] ?? learned?.[key]);
    if (value !== undefined) merged[key] = value;
    // agent 让用户选上下文大小时,模型库给的单个数不准(它不知道选了哪档),不用
    else if (key === "contextWindow" && merged["contextWindows"] !== undefined) continue;
    else if (catalog?.[key] !== undefined) {
      merged[key] = catalog[key];
      estimated.push(key);
    }
  }
  return Object.keys(merged).length === 0
    ? {}
    : {
        capabilities: merged as ModelCapabilities,
        ...(estimated.length > 0
          ? { capabilitiesEstimated: true as const, estimatedFields: estimated }
          : {}),
      };
}

/**
 * 某个模型收不收图片:"no" 只在 agent 自己上报了输入模态且不含图片时才给(模型库的估算不算,
 * 免得它错了就把用户挡住);`modelId` 为 null 时看 agent 报告的默认模型。
 */
export function imageInputOf(
  state: AgentModelState,
  modelId: string | null,
): "yes" | "no" | "unknown" {
  const id = modelId ?? state.fetched?.currentId ?? null;
  if (id === null) return "unknown";
  const model = [...(state.fetched?.models ?? []), ...state.custom].find(
    (entry) => entry.id === id,
  );
  const input = model?.capabilities?.input;
  if (input === undefined) return "unknown";
  if (input.includes("image")) return "yes";
  return model?.estimatedFields?.includes("input") === true ? "unknown" : "no";
}

/** 某个模型的上下文窗口(选"默认模型"时用 agent 上次报告的当前模型);不知道是 null。 */
export function contextWindowOf(state: AgentModelState, modelId: string | null): number | null {
  const id = modelId ?? state.fetched?.currentId ?? null;
  if (id === null) return null;
  const model = [...(state.fetched?.models ?? []), ...state.custom].find(
    (entry) => entry.id === id,
  );
  return model?.capabilities?.contextWindow ?? null;
}

/** 补全模型信息用的外部资料:模型库的索引、预设给的 provider 提示,和这个 Provider 的分组规则。 */
export interface ModelEnrichment {
  readonly catalog?: CatalogIndex | undefined;
  readonly providers?: ReadonlyArray<string> | undefined;
  /**
   * agent 自己没分组的模型归到哪组(`custom` 是用户手动添加的);返回 undefined 就不分组。
   * `reported` 是 agent 上报的整张清单(原样,没补全过),规则要看全貌时用。
   */
  readonly groupOf?:
    | ((
        model: AgentModel,
        custom: boolean,
        reported: ReadonlyArray<AgentModel>,
      ) => string | undefined)
    | undefined;
  /** 界面上显示的名字(只改显示,id 和模型库匹配仍用 agent 报的原名);返回 undefined 就用原名。用户手动添加的不改。 */
  readonly nameOf?:
    | ((model: AgentModel, reported: ReadonlyArray<AgentModel>) => string | undefined)
    | undefined;
  /** 这个 Provider 按套餐限制模型时可选的套餐(从低到高);没有就是不按套餐限制。 */
  readonly plans?: ReadonlyArray<{ readonly id: string; readonly label: string }> | undefined;
  /** 用户设的套餐下,这个模型至少要哪个套餐(显示名);能用就返回 undefined。 */
  readonly requiresPlanOf?: ((model: AgentModel, plan: string) => string | undefined) | undefined;
  /** 这个模型是否不含在订阅额度里、单独计费;是返回 true,否则返回 undefined。读取时算,不存库。 */
  readonly extraCostOf?: ((model: AgentModel) => boolean | undefined) | undefined;
  /** 这个模型是不是"主模型 + 副模型"的组合(Devin 的 Fusion);是就返回两边的显示名,界面据此把它们折成一项。 */
  readonly fusionOf?:
    | ((model: AgentModel) => { readonly main: string; readonly sidekick: string } | undefined)
    | undefined;
  /** 从模型本身(例如 description)补全倍率/价格;已有 pricing 或用户手动添加的不覆盖。 */
  readonly pricingOf?: ((model: AgentModel) => ModelPricing | undefined) | undefined;
  /** 这个模型是否免费(例如 description 里的 `0.00x Credit`);是返回 true,否则返回 undefined。用户手动添加的不算。 */
  readonly freeOf?: ((model: AgentModel) => boolean | undefined) | undefined;
  /** 从模型本身(例如 description 里的 `Reasoning` / `Vision`)补全能力;和 agent 上报的逐字段合并(上报优先)。用户手动添加的不算。 */
  readonly capabilitiesOf?: ((model: AgentModel) => ModelCapabilities | undefined) | undefined;
  /** 思考强度档位怎么排(agent 报的不是从低到高时用);不传就按 agent 报的顺序。 */
  readonly orderThinkingLevels?:
    | ((levels: ReadonlyArray<ThinkingLevel>) => ThinkingLevel[])
    | undefined;
}

function enrichModel(
  model: AgentModel,
  learned: Learned,
  reported: ReadonlyArray<AgentModel>,
  enrichment?: ModelEnrichment,
  custom = false,
  plan: string | null = null,
): AgentModel {
  const {
    capabilities: reportedCapabilities,
    capabilitiesEstimated: _estimated,
    estimatedFields: _fields,
    ...rest
  } = model;
  const group = rest.group ?? enrichment?.groupOf?.(model, custom, reported);
  const name = custom ? undefined : enrichment?.nameOf?.(model, reported);
  // 用户手动添加的不算 Fusion 组合:界面里它们总是单独列出
  const fusion = custom ? undefined : (rest.fusion ?? enrichment?.fusionOf?.(model));
  const pricing = custom ? rest.pricing : (rest.pricing ?? enrichment?.pricingOf?.(model));
  const free = rest.free ?? (custom ? undefined : enrichment?.freeOf?.(model));
  const requiresPlan =
    plan === null || custom ? undefined : enrichment?.requiresPlanOf?.(model, plan);
  const extraCost = custom ? undefined : enrichment?.extraCostOf?.(model);
  const entry = enrichment?.catalog?.lookup({
    id: model.id,
    name: model.name,
    description: model.description,
    providers: enrichment.providers,
  });
  const ruleCapabilities = custom ? undefined : enrichment?.capabilitiesOf?.(model);
  const reportedWithRule =
    ruleCapabilities === undefined
      ? reportedCapabilities
      : reportedCapabilities === undefined
        ? ruleCapabilities
        : { ...ruleCapabilities, ...reportedCapabilities };
  const merged = mergeCapabilities(
    reportedWithRule,
    learned[model.id],
    entry === null || entry === undefined ? undefined : catalogCapabilities(entry),
  );
  const levels = merged.capabilities?.thinkingLevels;
  const order = enrichment?.orderThinkingLevels;
  const ordered =
    order === undefined || levels === undefined
      ? merged
      : {
          ...merged,
          capabilities: { ...merged.capabilities, thinkingLevels: order(levels) },
        };
  return {
    ...rest,
    ...(name === undefined ? {} : { name }),
    ...(group === undefined ? {} : { group }),
    ...(fusion === undefined ? {} : { fusion }),
    ...(free === true ? { free: true } : {}),
    ...(pricing === undefined ? {} : { pricing }),
    ...(requiresPlan === undefined ? {} : { requiresPlan }),
    ...(extraCost === true ? { extraCost: true } : {}),
    ...ordered,
  };
}

/** 去掉空 id、重复 id,裁掉过长的字段;`strict` 时遇到不合规的直接抛(用户提交的),否则悄悄丢掉。 */
export function normalizeModels(models: ReadonlyArray<AgentModel>, strict = false): AgentModel[] {
  const seen = new Set<string>();
  const result: AgentModel[] = [];
  for (const model of models) {
    const id = model.id.trim();
    if (id === "" || id.length > MAX_ID_LENGTH) {
      if (strict) throw new Error("Invalid model.");
      continue;
    }
    if (seen.has(id)) continue;
    seen.add(id);
    const name = model.name.trim().slice(0, MAX_NAME_LENGTH) || id;
    const description = model.description?.trim().slice(0, MAX_DESCRIPTION_LENGTH);
    const group = model.group?.trim().slice(0, MAX_NAME_LENGTH);
    const capabilities = sanitizeCapabilities(model.capabilities);
    result.push({
      id,
      name,
      ...(description ? { description } : {}),
      ...(group ? { group } : {}),
      ...(model.free === true ? { free: true } : {}),
      ...(model.pricing === undefined ? {} : { pricing: model.pricing }),
      ...(capabilities === undefined ? {} : { capabilities }),
    });
    if (result.length === MAX_MODELS) break;
  }
  return result;
}

const normalizeIds = (ids: ReadonlyArray<string>): string[] => {
  const result = new Set<string>();
  for (const raw of ids) {
    const id = raw.trim();
    if (id === "" || id.length > MAX_ID_LENGTH) throw new Error("Invalid model.");
    result.add(id);
    if (result.size === MAX_MODELS) break;
  }
  return [...result];
};

const row = (db: Db, agentId: string): Row | undefined =>
  db
    .prepare(
      "SELECT fetched_json, fetched_at, hidden_json, custom_json, favorites_json, order_json, learned_json, account_plan FROM agent_models WHERE agent_id = ?",
    )
    .get(agentId) as Row | undefined;

const parseLearned = (json: string): Learned => {
  try {
    const parsed = JSON.parse(json) as unknown;
    return isRecord(parsed) ? (parsed as Learned) : {};
  } catch {
    return {};
  }
};

/** 读某个 agent 的模型状态;带 `enrichment` 时每个模型的能力是合并后的(agent > 学到的 > 模型库)。 */
export function getAgentModelState(
  db: Db,
  agentId: string,
  enrichment?: ModelEnrichment,
): AgentModelState {
  const found = row(db, agentId);
  const plans = enrichment?.plans === undefined ? {} : { plans: enrichment.plans };
  if (found === undefined)
    return { fetched: null, hidden: [], custom: [], favorites: [], order: [], ...plans };
  const learned = parseLearned(found.learned_json);
  const plan = found.account_plan;
  const stored =
    found.fetched_json === null || found.fetched_at === null
      ? null
      : (JSON.parse(found.fetched_json) as Omit<
          NonNullable<AgentModelState["fetched"]>,
          "fetchedAt"
        >);
  const reported = stored?.models ?? [];
  const enrich = (models: ReadonlyArray<AgentModel>, custom = false): AgentModel[] =>
    models.map((model) => enrichModel(model, learned, reported, enrichment, custom, plan));
  const fetched =
    stored === null || found.fetched_at === null
      ? null
      : { ...stored, models: enrich(stored.models), fetchedAt: found.fetched_at };
  return {
    fetched,
    hidden: JSON.parse(found.hidden_json) as string[],
    custom: enrich(JSON.parse(found.custom_json) as AgentModel[], true),
    favorites: JSON.parse(found.favorites_json) as string[],
    order: JSON.parse(found.order_json) as string[],
    ...(plan === null ? {} : { plan }),
    ...plans,
  };
}

/**
 * 同一组的模型排在一起:组按第一次出现的先后,组内保持原来的顺序(手动排过的顺序决定哪组在前)。
 * 一个模型都没分组就原样返回;没分组的那些自成一段(界面叫"其他")。
 */
export function clusterByGroup(models: ReadonlyArray<AgentModel>): AgentModel[] {
  if (!models.some((model) => model.group !== undefined)) return [...models];
  const buckets = new Map<string, AgentModel[]>();
  for (const model of models) {
    const key = model.group ?? "";
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [model]);
    else bucket.push(model);
  }
  return [...buckets.values()].flat();
}

/**
 * 对话里可选的模型:读取到的清单去掉隐藏的,再加上手动添加的;
 * 收藏只保留其中还在的。手动排过的顺序优先,没排过的跟在后面(保持原来的先后)。
 */
export function pickerModels(state: AgentModelState): {
  models: AgentModel[];
  favorites: string[];
} {
  const hidden = new Set(state.hidden);
  const reported = (state.fetched?.models ?? []).filter((model) => !hidden.has(model.id));
  const reportedIds = new Set(reported.map((model) => model.id));
  const rank = new Map(state.order.map((id, index) => [id, index]));
  const models = [...reported, ...state.custom.filter((model) => !reportedIds.has(model.id))]
    .map((model, index) => ({ model, index }))
    .sort(
      (a, b) =>
        (rank.get(a.model.id) ?? Infinity) - (rank.get(b.model.id) ?? Infinity) ||
        a.index - b.index,
    )
    .map(({ model }) => model);
  const folded = clusterByGroup(foldContextVariants(models));
  const renamed = foldedVariantIds(models);
  const ids = new Set(folded.map((model) => model.id));
  return {
    models: folded,
    favorites: [...new Set(state.favorites.map((id) => renamed.get(id) ?? id))].filter((id) =>
      ids.has(id),
    ),
  };
}

const ensureRow = (db: Db, agentId: string): void => {
  db.prepare("INSERT OR IGNORE INTO agent_models (agent_id) VALUES (?)").run(agentId);
};

/**
 * 存下手动读取到的清单;不动隐藏、手动添加和收藏的设置。`free` 是 Provider 自己说免费的模型 id,
 * 清单里命中的打上 `free`;问不出来(null / 不传)就都不打。`allowances`、`pricing` 同理。
 */
export function saveFetchedModels(
  db: Db,
  agentId: string,
  catalog: ModelCatalog,
  free?: ReadonlySet<string> | null,
  allowances?: ReadonlyMap<string, ModelAllowance> | null,
  pricing?: ReadonlyMap<string, ModelPricing> | null,
): void {
  const models = normalizeModels(catalog.models).map((model) => {
    const allowance = allowances?.get(model.id);
    const price = pricing?.get(model.id);
    return {
      ...model,
      ...(free?.has(model.id) === true ? { free: true } : {}),
      ...(allowance === undefined ? {} : { allowance }),
      ...(price === undefined ? {} : { pricing: price }),
    };
  });
  ensureRow(db, agentId);
  db.prepare("UPDATE agent_models SET fetched_json = ?, fetched_at = ? WHERE agent_id = ?").run(
    JSON.stringify({ models, currentId: catalog.currentId }),
    nowIso(),
    agentId,
  );
}

/** 整份替换隐藏的 id、手动添加的模型和/或手动排的顺序;不传的不动。 */
export function updateAgentModels(
  db: Db,
  agentId: string,
  patch: {
    hidden?: ReadonlyArray<string>;
    custom?: ReadonlyArray<AgentModel>;
    order?: ReadonlyArray<string>;
    /** 用户设的套餐(id);null 是清掉。 */
    plan?: string | null;
  },
): void {
  const hidden = patch.hidden === undefined ? undefined : normalizeIds(patch.hidden);
  const custom = patch.custom === undefined ? undefined : normalizeModels(patch.custom, true);
  const order = patch.order === undefined ? undefined : normalizeIds(patch.order);
  ensureRow(db, agentId);
  if (patch.plan !== undefined)
    db.prepare("UPDATE agent_models SET account_plan = ? WHERE agent_id = ?").run(
      patch.plan === null ? null : patch.plan.trim().slice(0, MAX_ID_LENGTH) || null,
      agentId,
    );
  if (order !== undefined)
    db.prepare("UPDATE agent_models SET order_json = ? WHERE agent_id = ?").run(
      JSON.stringify(order),
      agentId,
    );
  if (hidden !== undefined)
    db.prepare("UPDATE agent_models SET hidden_json = ? WHERE agent_id = ?").run(
      JSON.stringify(hidden),
      agentId,
    );
  if (custom !== undefined)
    db.prepare("UPDATE agent_models SET custom_json = ? WHERE agent_id = ?").run(
      JSON.stringify(custom),
      agentId,
    );
}

export function setModelFavorite(
  db: Db,
  agentId: string,
  modelId: string,
  favorite: boolean,
): void {
  const [id] = normalizeIds([modelId]);
  const current = getAgentModelState(db, agentId).favorites.filter((entry) => entry !== id);
  ensureRow(db, agentId);
  db.prepare("UPDATE agent_models SET favorites_json = ? WHERE agent_id = ?").run(
    JSON.stringify(favorite ? [...current, id] : current),
    agentId,
  );
}

/** 记住某个模型有哪几档思考强度、可选哪几种上下文大小、能不能开 Ultracode、有哪几档速度(会话里读到的);和已存的一样就不写。 */
export function learnModelCapabilities(
  db: Db,
  agentId: string,
  modelId: string,
  patch: {
    readonly thinkingLevels?: ReadonlyArray<ThinkingLevel>;
    readonly contextWindows?: ReadonlyArray<number>;
    readonly ultracode?: boolean;
    /** 当前模型的速度档;空列表 = 这个模型没有速度档(记下来,免得界面一直以为有)。 */
    readonly speeds?: ReadonlyArray<ThinkingLevel>;
  },
): void {
  const levels = thinkingLevelsOf(patch.thinkingLevels);
  const speeds = thinkingLevelsOf(patch.speeds);
  const windows = contextWindowsOf(patch.contextWindows);
  const id = modelId.trim();
  if (id === "" || id.length > MAX_ID_LENGTH) return;
  const learned = parseLearned(row(db, agentId)?.learned_json ?? "{}");
  const before = learned[id] ?? {};
  const next = {
    ...before,
    ...(levels === undefined || levels.length === 0 ? {} : { thinkingLevels: levels }),
    ...(windows === undefined ? {} : { contextWindows: windows }),
    ...(patch.ultracode === undefined ? {} : { ultracode: patch.ultracode }),
    ...(speeds === undefined ? {} : { speeds }),
  };
  if (JSON.stringify(before) === JSON.stringify(next)) return;
  if (!(id in learned) && Object.keys(learned).length >= MAX_MODELS) return;
  ensureRow(db, agentId);
  db.prepare("UPDATE agent_models SET learned_json = ? WHERE agent_id = ?").run(
    JSON.stringify({ ...learned, [id]: next }),
    agentId,
  );
}

/** 记住 agent 有没有计划模式(开了会话才知道);和已存的一样就不写。 */
export function learnPlanModeSupport(db: Db, agentId: string, support: "native" | "none"): void {
  if (learnedPlanModeSupport(db, agentId) === support) return;
  ensureRow(db, agentId);
  db.prepare("UPDATE agent_models SET plan_mode = ? WHERE agent_id = ?").run(support, agentId);
}

export function learnedPlanModeSupport(db: Db, agentId: string): "native" | "none" | undefined {
  const found = db.prepare("SELECT plan_mode FROM agent_models WHERE agent_id = ?").get(agentId) as
    | { plan_mode: string | null }
    | undefined;
  const value = found?.plan_mode;
  return value === "native" || value === "none" ? value : undefined;
}

/** 记住 agent 有没有 smart-approve 原生模式(开了会话才知道);和已存的一样就不写。 */
export function learnSmartApproveSupport(db: Db, agentId: string, supported: boolean): void {
  if (learnedSmartApproveSupport(db, agentId) === supported) return;
  ensureRow(db, agentId);
  db.prepare("UPDATE agent_models SET smart_approve = ? WHERE agent_id = ?").run(
    supported ? "true" : "false",
    agentId,
  );
}

export function learnedSmartApproveSupport(db: Db, agentId: string): boolean | undefined {
  const found = db
    .prepare("SELECT smart_approve FROM agent_models WHERE agent_id = ?")
    .get(agentId) as { smart_approve: string | null } | undefined;
  const value = found?.smart_approve;
  return value === "true" ? true : value === "false" ? false : undefined;
}

export function deleteAgentModels(db: Db, agentId: string): void {
  db.prepare("DELETE FROM agent_models WHERE agent_id = ?").run(agentId);
}
