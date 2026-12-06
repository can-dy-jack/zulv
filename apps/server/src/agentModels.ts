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
  selected_json: string;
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

const row = (db: Db, agentId: string): Row | undefined =>
  db
    .prepare("SELECT fetched_json, fetched_at, selected_json FROM agent_models WHERE agent_id = ?")
    .get(agentId) as Row | undefined;

/** 用户挑出来、在对话里可选的模型。 */
export function selectedModels(db: Db, agentId: string): AgentModel[] {
  const found = row(db, agentId);
  return found === undefined ? [] : (JSON.parse(found.selected_json) as AgentModel[]);
}

export function getAgentModelState(db: Db, agentId: string): AgentModelState {
  const found = row(db, agentId);
  if (found === undefined) return { fetched: null, selected: [] };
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
  return { fetched, selected: JSON.parse(found.selected_json) as AgentModel[] };
}

/** 存下手动读取到的清单;不动用户已经挑的那部分。 */
export function saveFetchedModels(db: Db, agentId: string, catalog: ModelCatalog): void {
  const models = normalizeModels(catalog.models);
  db.prepare(
    `INSERT INTO agent_models (agent_id, fetched_json, fetched_at) VALUES (?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET
       fetched_json = excluded.fetched_json, fetched_at = excluded.fetched_at`,
  ).run(agentId, JSON.stringify({ models, currentId: catalog.currentId }), nowIso());
}

/** 整份替换用户挑出来的模型;可以含清单里没有的(手填)。 */
export function saveSelectedModels(
  db: Db,
  agentId: string,
  selected: ReadonlyArray<AgentModel>,
): void {
  db.prepare(
    `INSERT INTO agent_models (agent_id, selected_json) VALUES (?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET selected_json = excluded.selected_json`,
  ).run(agentId, JSON.stringify(normalizeModels(selected, true)));
}

export function deleteAgentModels(db: Db, agentId: string): void {
  db.prepare("DELETE FROM agent_models WHERE agent_id = ?").run(agentId);
}
