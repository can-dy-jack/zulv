import type { AgentModel, AgentModelState } from "@zulv/contracts";
import type { ModelCatalog } from "@zulv/provider-core/server/adapter";
import { nowIso, type Db } from "./db.ts";

const MAX_MODELS = 1024;
const MAX_ID_LENGTH = 512;
const MAX_NAME_LENGTH = 256;
const MAX_DESCRIPTION_LENGTH = 1024;

interface Row {
  fetched_json: string | null;
  fetched_at: string | null;
  hidden_json: string;
  custom_json: string;
  favorites_json: string;
  order_json: string;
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
    result.push({ id, name, ...(description ? { description } : {}) });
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
      "SELECT fetched_json, fetched_at, hidden_json, custom_json, favorites_json, order_json FROM agent_models WHERE agent_id = ?",
    )
    .get(agentId) as Row | undefined;

export function getAgentModelState(db: Db, agentId: string): AgentModelState {
  const found = row(db, agentId);
  if (found === undefined)
    return { fetched: null, hidden: [], custom: [], favorites: [], order: [] };
  const fetched =
    found.fetched_json === null || found.fetched_at === null
      ? null
      : {
          ...(JSON.parse(found.fetched_json) as Omit<
            NonNullable<AgentModelState["fetched"]>,
            "fetchedAt"
          >),
          fetchedAt: found.fetched_at,
        };
  return {
    fetched,
    hidden: JSON.parse(found.hidden_json) as string[],
    custom: JSON.parse(found.custom_json) as AgentModel[],
    favorites: JSON.parse(found.favorites_json) as string[],
    order: JSON.parse(found.order_json) as string[],
  };
}

/**
 * 对话里可选的模型(和 Dispatch 一样):读取到的清单去掉隐藏的,再加上手动添加的;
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
  const ids = new Set(models.map((model) => model.id));
  return { models, favorites: state.favorites.filter((id) => ids.has(id)) };
}

const ensureRow = (db: Db, agentId: string): void => {
  db.prepare("INSERT OR IGNORE INTO agent_models (agent_id) VALUES (?)").run(agentId);
};

/** 存下手动读取到的清单;不动隐藏、手动添加和收藏的设置。 */
export function saveFetchedModels(db: Db, agentId: string, catalog: ModelCatalog): void {
  const models = normalizeModels(catalog.models);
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
  },
): void {
  const hidden = patch.hidden === undefined ? undefined : normalizeIds(patch.hidden);
  const custom = patch.custom === undefined ? undefined : normalizeModels(patch.custom, true);
  const order = patch.order === undefined ? undefined : normalizeIds(patch.order);
  ensureRow(db, agentId);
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

export function deleteAgentModels(db: Db, agentId: string): void {
  db.prepare("DELETE FROM agent_models WHERE agent_id = ?").run(agentId);
}
