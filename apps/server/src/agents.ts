import { randomUUID } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { AgentInfo, AgentKind, AgentList } from "@zulv/contracts";
import type { ProviderAdapter } from "@zulv/provider-core/server/adapter";
import { createAcpAdapter } from "@zulv/provider-acp/server/acpAdapter";
import { createPiAdapter } from "@zulv/provider-pi/server/piAdapter";
import { deleteAgentModels, selectedModels } from "./agentModels.ts";
import { nowIso, type Db } from "./db.ts";

/** 内置 agent 的固定 id;其中 demo 不依赖任何外部命令。 */
export const DEMO_AGENT_ID = "demo";

export interface AgentDef {
  readonly id: string;
  readonly name: string;
  readonly kind: AgentKind;
  readonly command: ReadonlyArray<string>;
  readonly builtin: boolean;
}

export interface ResolvedAgent {
  readonly agent: AgentDef;
  readonly adapter: ProviderAdapter;
}

/** 会话和编排只依赖这个:按 id 取 agent 和它的适配器,以及没指定时用哪个。 */
export interface AgentResolver {
  get(agentId: string): ResolvedAgent | null;
  defaultId(): string;
}

export interface AgentRegistry extends AgentResolver {
  list(): AgentList;
  save(input: { agentId?: string; name: string; kind: AgentKind; command: string }): AgentInfo;
  remove(agentId: string): void;
}

/** 内置预设。以后要加别的 agent,往这里写一行即可。demo 的命令在运行时换成内置 fake agent。 */
const BUILTINS: ReadonlyArray<AgentDef> = [
  { id: "pi", name: "pi", kind: "pi", command: ["pi"], builtin: true },
  { id: "opencode", name: "opencode", kind: "acp", command: ["opencode", "acp"], builtin: true },
  {
    id: "gemini",
    name: "Gemini CLI",
    kind: "acp",
    command: ["gemini", "--experimental-acp"],
    builtin: true,
  },
  { id: DEMO_AGENT_ID, name: "Demo", kind: "acp", command: [], builtin: true },
];

export const splitCommand = (command: string | undefined): string[] =>
  command?.trim().split(/\s+/).filter(Boolean) ?? [];

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** 被动查找:只看文件在不在、能不能执行,不启动任何进程。绝对路径直接检查,否则按 PATH 找。 */
export function findExecutable(command: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const windows = process.platform === "win32";
  const extensions = windows ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";") : [""];
  const candidates = (base: string) => [base, ...extensions.map((ext) => base + ext)];
  if (isAbsolute(command) || command.includes("/") || (windows && command.includes("\\")))
    return candidates(command).some(isExecutable);
  const path = env.PATH ?? env.Path ?? "";
  return path
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => candidates(join(dir, command)).some(isExecutable));
}

interface AgentRow {
  agent_id: string;
  name: string;
  kind: string;
  command_json: string;
}

export interface AgentRegistryOptions {
  readonly db: Db;
  /** demo agent 的启动命令(内置 fake agent)。 */
  readonly fakeAgentCommand: ReadonlyArray<string>;
  /** pi 的会话文件放在这个目录下,不污染用户自己的 ~/.pi。 */
  readonly piSessionDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export function createAgentRegistry({
  db,
  fakeAgentCommand,
  piSessionDir = join(tmpdir(), "zulv-pi-sessions"),
  env = process.env,
}: AgentRegistryOptions): AgentRegistry {
  const adapters = new Map<string, { key: string; adapter: ProviderAdapter }>();

  const custom = (): AgentDef[] =>
    (
      db
        .prepare("SELECT * FROM agents ORDER BY created_at, agent_id")
        .all() as unknown as AgentRow[]
    ).map((row) => ({
      id: row.agent_id,
      name: row.name,
      kind: row.kind === "pi" ? "pi" : "acp",
      command: JSON.parse(row.command_json) as string[],
      builtin: false,
    }));

  const all = (): AgentDef[] => [...BUILTINS, ...custom()];

  const launchCommand = (agent: AgentDef): ReadonlyArray<string> =>
    agent.id === DEMO_AGENT_ID && agent.builtin ? fakeAgentCommand : agent.command;

  const availableOf = (agent: AgentDef): boolean => {
    if (agent.id === DEMO_AGENT_ID && agent.builtin) return true;
    const [command] = agent.command;
    return command !== undefined && findExecutable(command, env);
  };

  function adapterFor(agent: AgentDef): ProviderAdapter {
    const command = launchCommand(agent);
    const key = `${agent.kind}\0${command.join("\0")}`;
    const cached = adapters.get(agent.id);
    if (cached?.key === key) return cached.adapter;
    const [file = process.execPath, ...args] = command;
    const adapter =
      agent.kind === "pi"
        ? createPiAdapter({
            spawn: (cwd, sessionId) => ({
              command: file,
              args: [
                ...args,
                "--mode",
                "rpc",
                "--session-dir",
                piSessionDir,
                "--session-id",
                sessionId,
              ],
              cwd,
            }),
          })
        : createAcpAdapter({ connect: (cwd) => ({ command: file, args, cwd }) });
    adapters.set(agent.id, { key, adapter });
    return adapter;
  }

  const infoOf = (agent: AgentDef): AgentInfo => ({
    id: agent.id,
    name: agent.name,
    kind: agent.kind,
    command: agent.id === DEMO_AGENT_ID && agent.builtin ? [] : agent.command,
    builtin: agent.builtin,
    available: availableOf(agent),
    capabilities: adapterFor(agent).capabilities,
    models: selectedModels(db, agent.id),
  });

  function defaultId(): string {
    const candidates = all().filter((agent) => agent.id !== DEMO_AGENT_ID);
    return candidates.find(availableOf)?.id ?? DEMO_AGENT_ID;
  }

  return {
    get(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      return agent === undefined ? null : { agent, adapter: adapterFor(agent) };
    },
    defaultId,
    list: () => ({ agents: all().map(infoOf), defaultAgentId: defaultId() }),
    save({ agentId, name, kind, command }) {
      const trimmed = name.trim();
      const parts = splitCommand(command);
      if (trimmed === "") throw new Error("The agent needs a name.");
      if (parts.length === 0) throw new Error("The agent needs a command.");
      if (agentId === undefined) {
        const id = randomUUID();
        db.prepare(
          "INSERT INTO agents (agent_id, name, kind, command_json, created_at) VALUES (?, ?, ?, ?, ?)",
        ).run(id, trimmed, kind, JSON.stringify(parts), nowIso());
        return infoOf(custom().find((agent) => agent.id === id)!);
      }
      const existing = custom().find((agent) => agent.id === agentId);
      if (existing === undefined)
        throw new Error(
          BUILTINS.some((agent) => agent.id === agentId)
            ? "Built-in agents cannot be changed."
            : "Unknown agent.",
        );
      if (existing.kind !== kind) throw new Error("An agent's kind cannot be changed.");
      db.prepare("UPDATE agents SET name = ?, command_json = ? WHERE agent_id = ?").run(
        trimmed,
        JSON.stringify(parts),
        agentId,
      );
      return infoOf(custom().find((agent) => agent.id === agentId)!);
    },
    remove(agentId) {
      if (BUILTINS.some((agent) => agent.id === agentId))
        throw new Error("Built-in agents cannot be removed.");
      if (db.prepare("DELETE FROM agents WHERE agent_id = ?").run(agentId).changes === 0)
        throw new Error("Unknown agent.");
      adapters.delete(agentId);
      deleteAgentModels(db, agentId);
    },
  };
}
