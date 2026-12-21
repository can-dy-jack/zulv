import type { SlashCommand } from "@zulv/contracts";
import type { SlashCommandInfo } from "@zulv/provider-core/server/adapter";
import { nowIso, type Db } from "../persistence/db.ts";

export const MAX_SLASH_COMMANDS = 200;
/** 5 分钟内读过的列表直接用,过期了再开临时会话读一次。 */
export const SLASH_COMMANDS_TTL_MS = 5 * 60_000;
const MAX_NAME_CHARS = 64;
const MAX_DESCRIPTION_CHARS = 300;
const MAX_HINT_CHARS = 80;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/**
 * 清理 agent 报上来的命令:去掉前导 `/`,名字为空、含空白或太长的丢掉,说明和参数提示截短,
 * 重名只留第一个,最多 `MAX_SLASH_COMMANDS` 条。
 */
export function normalizeSlashCommands(raw: ReadonlyArray<SlashCommandInfo>): SlashCommand[] {
  const seen = new Set<string>();
  const commands: SlashCommand[] = [];
  for (const command of raw) {
    const name = command.name.trim().replace(/^\/+/, "");
    if (name === "" || /\s/.test(name) || name.length > MAX_NAME_CHARS || seen.has(name)) continue;
    seen.add(name);
    const description = command.description?.trim();
    const hint = command.input?.hint?.trim();
    commands.push({
      name,
      ...(description ? { description: clip(description, MAX_DESCRIPTION_CHARS) } : {}),
      ...(command.input === undefined
        ? {}
        : { input: hint ? { hint: clip(hint, MAX_HINT_CHARS) } : {} }),
      ...(command.source === undefined ? {} : { source: command.source }),
      ...(command.scope === undefined ? {} : { scope: command.scope }),
    });
    if (commands.length === MAX_SLASH_COMMANDS) break;
  }
  return commands;
}

/** 记下 agent 在这个项目里报的命令(开着的会话报的,或临时会话读到的),连同读到的时间。 */
export function saveSlashCommands(
  db: Db,
  agentId: string,
  projectId: string,
  raw: ReadonlyArray<SlashCommandInfo>,
  checkedAt = nowIso(),
): void {
  db.prepare(
    `INSERT INTO agent_commands (agent_id, project_id, commands_json, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (agent_id, project_id) DO UPDATE SET commands_json = excluded.commands_json,
       updated_at = excluded.updated_at`,
  ).run(agentId, projectId, JSON.stringify(normalizeSlashCommands(raw)), checkedAt);
}

/** 上次记下的命令和读到的时间;从没记过是 null。 */
export function getSlashCommands(
  db: Db,
  agentId: string,
  projectId: string,
): { readonly commands: SlashCommand[]; readonly checkedAt: string } | null {
  const row = db
    .prepare(
      "SELECT commands_json, updated_at FROM agent_commands WHERE agent_id = ? AND project_id = ?",
    )
    .get(agentId, projectId) as { commands_json: string; updated_at: string } | undefined;
  return row === undefined
    ? null
    : { commands: JSON.parse(row.commands_json) as SlashCommand[], checkedAt: row.updated_at };
}

export const isSlashCommandsFresh = (checkedAt: string, now = Date.now()): boolean =>
  now - Date.parse(checkedAt) < SLASH_COMMANDS_TTL_MS;
