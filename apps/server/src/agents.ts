import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import type { AgentAuthStatus, AgentInfo, AgentKind, AgentList, AgentSetup } from "@zulv/contracts";
import type { ProviderAdapter } from "@zulv/provider-core/server/adapter";
import { createAcpAdapter } from "@zulv/provider-acp/server/acpAdapter";
import { createPiAdapter } from "@zulv/provider-pi/server/piAdapter";
import { createAgentInstaller, type InstallSpec, type SetupHint } from "./agentInstall.ts";
import { deleteAgentModels, getAgentModelState, pickerModels } from "./agentModels.ts";
import { nowIso, type Db } from "./db.ts";

/** 内置 agent 的固定 id;其中 demo 不依赖任何外部命令。 */
export const DEMO_AGENT_ID = "demo";

export interface AgentDef {
  readonly id: string;
  readonly name: string;
  readonly kind: AgentKind;
  readonly command: ReadonlyArray<string>;
  readonly builtin: boolean;
  /** 设置里没有开关记录时是不是开着:内置的只有 pi 和 demo 默认开(照 Dispatch,别的要用户自己打开);自定义的默认开。 */
  readonly enabledByDefault: boolean;
  /** zulv 能替用户装的(固定的 npm 包和版本,装到 zulv 自己的目录);没有就只能用户自己装。 */
  readonly install?: InstallSpec;
  /** 用户自己装时给界面显示的命令和文档。 */
  readonly hint?: SetupHint;
}

export interface ResolvedAgent {
  readonly agent: AgentDef;
  readonly adapter: ProviderAdapter;
}

/** 会话和编排只依赖这个:按 id 取 agent 和它的适配器、它开着没有,以及没指定时用哪个。 */
export interface AgentResolver {
  get(agentId: string): ResolvedAgent | null;
  isEnabled(agentId: string): boolean;
  defaultId(): string;
}

export interface AgentRegistry extends AgentResolver {
  list(): AgentList;
  save(input: { agentId?: string; name: string; kind: AgentKind; command: string }): AgentInfo;
  remove(agentId: string): void;
  setEnabled(agentId: string, enabled: boolean): AgentInfo;
  /** 把 agent 装到 zulv 自己的目录里(只有带 `install` 的内置 agent);装完才返回,失败抛错。 */
  install(agentId: string): Promise<AgentInfo>;
  /** 取消正在进行的安装。 */
  cancelInstall(agentId: string): AgentInfo;
  /** 删掉 zulv 装的那份(不碰用户自己装的)。 */
  removeInstall(agentId: string): AgentInfo;
  /**
   * 重新检查开着且装了的 agent 的状态(spawn 进程:握手、读版本和登录状态)并更新缓存。
   * `deep` 才会为 ACP agent 开一个临时会话确认登录状态,只在用户主动刷新时用;
   * `deferFailure` 用于后台定时检查:原本 ready 的这次检查失败时先不更新(`deferred`),由调用方稍后重查。
   */
  refresh(
    agentId: string,
    options?: { readonly deep?: boolean; readonly deferFailure?: boolean },
  ): Promise<{ readonly info: AgentInfo; readonly deferred: boolean }>;
}

/** 内置预设。以后要加别的 agent,往这里写一行即可。demo 的命令在运行时换成内置 fake agent。 */
const BUILTINS: ReadonlyArray<AgentDef> = [
  {
    id: "pi",
    name: "pi",
    kind: "pi",
    command: ["pi"],
    builtin: true,
    enabledByDefault: true,
    hint: { command: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent" },
  },
  {
    id: "claude",
    name: "Claude Code",
    kind: "acp",
    // Claude Code 本身不说 ACP,靠官方适配器;适配器 zulv 能替用户装(版本取发布满一周的稳定版)
    command: ["claude-agent-acp"],
    builtin: true,
    enabledByDefault: false,
    install: {
      package: "@agentclientprotocol/claude-agent-acp",
      version: "0.113.0",
      bin: "claude-agent-acp",
    },
    hint: { url: "https://github.com/agentclientprotocol/claude-agent-acp" },
  },
  {
    id: "omp",
    name: "omp",
    kind: "acp",
    command: ["omp", "acp"],
    builtin: true,
    enabledByDefault: false,
    hint: { url: "https://omp.sh" },
  },
  {
    id: "opencode",
    name: "opencode",
    kind: "acp",
    command: ["opencode", "acp"],
    builtin: true,
    enabledByDefault: false,
    hint: { command: "npm install -g opencode-ai", url: "https://opencode.ai" },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    kind: "acp",
    command: ["gemini", "--experimental-acp"],
    builtin: true,
    enabledByDefault: false,
    hint: {
      command: "npm install -g @google/gemini-cli",
      url: "https://github.com/google-gemini/gemini-cli",
    },
  },
  {
    id: DEMO_AGENT_ID,
    name: "Demo",
    kind: "acp",
    command: [],
    builtin: true,
    enabledByDefault: true,
  },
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

/** 上次检查的结果(只缓存在内存里,重启后重新检查);命令或协议变了就作废。 */
interface Health {
  readonly status: "ready" | "warning" | "error";
  readonly auth: AgentAuthStatus;
  readonly version: string | null;
  readonly message: string | undefined;
  readonly checkedAt: string;
}

/** 对外的状态部分(AgentInfo 里和检查有关的字段)。 */
type HealthView = Pick<AgentInfo, "status" | "auth" | "version" | "checkedAt"> & {
  readonly message?: string;
};

const MAX_MESSAGE_CHARS = 300;
const VERSION_TIMEOUT_MS = 5000;

/** 错误信息给人看:只留第一行,截短。 */
const brief = (error: unknown): string => {
  const text = (error instanceof Error ? error.message : String(error)).trim().split("\n")[0] ?? "";
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
};

/** `<command> --version`,读不出来(没这个选项、超时、非零退出)就是 null。pi 的 RPC 不报版本,只能这样问。 */
function readVersion(
  file: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      file,
      [...args, "--version"],
      { cwd, env, timeout: VERSION_TIMEOUT_MS, windowsHide: true },
      (error, stdout, stderr) =>
        resolve(
          error === null
            ? (`${stdout}\n${stderr}`.match(/\bv?(\d+\.\d+\.\d+\S*)/)?.[1] ?? null)
            : null,
        ),
    );
  });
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
  /** zulv 替用户装的 agent 放在这里(`<toolsDir>/<agentId>/<version>/`)。 */
  readonly toolsDir?: string;
  readonly env?: NodeJS.ProcessEnv;
}

export function createAgentRegistry({
  db,
  fakeAgentCommand,
  piSessionDir = join(tmpdir(), "zulv-pi-sessions"),
  toolsDir = join(tmpdir(), "zulv-tools"),
  env = process.env,
}: AgentRegistryOptions): AgentRegistry {
  const adapters = new Map<string, { key: string; adapter: ProviderAdapter }>();
  const healths = new Map<string, { key: string; health: Health }>();
  const checks = new Map<string, Promise<{ info: AgentInfo; deferred: boolean }>>();
  const installer = createAgentInstaller({
    toolsDir,
    env,
    hasCommand: (command) => findExecutable(command, env),
  });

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
      enabledByDefault: true,
    }));

  const all = (): AgentDef[] => [...BUILTINS, ...custom()];

  /** 用户自己装在 PATH 里的优先;没有才用 zulv 装的那份(换成绝对路径,不依赖 PATH)。 */
  const launchCommand = (agent: AgentDef): ReadonlyArray<string> => {
    if (agent.id === DEMO_AGENT_ID && agent.builtin) return fakeAgentCommand;
    const [command, ...rest] = agent.command;
    if (agent.install === undefined || command === undefined || findExecutable(command, env))
      return agent.command;
    const managed = installer.managedCommand(agent.id, agent.install);
    return managed === null ? agent.command : [managed, ...rest];
  };

  const isEnabled = (agentId: string): boolean => {
    const row = db.prepare("SELECT enabled FROM agent_settings WHERE agent_id = ?").get(agentId) as
      | { enabled: number }
      | undefined;
    if (row !== undefined) return row.enabled === 1;
    return BUILTINS.find((agent) => agent.id === agentId)?.enabledByDefault ?? true;
  };

  /** demo 不依赖外部命令,总是好的,不用检查。 */
  const isDemo = (agent: AgentDef): boolean => agent.id === DEMO_AGENT_ID && agent.builtin;

  const availableOf = (agent: AgentDef): boolean => {
    if (agent.id === DEMO_AGENT_ID && agent.builtin) return true;
    const [command] = agent.command;
    if (command === undefined) return false;
    return (
      findExecutable(command, env) ||
      (agent.install !== undefined && installer.managedCommand(agent.id, agent.install) !== null)
    );
  };

  const setupOf = (agent: AgentDef): AgentSetup | undefined => {
    const { install, hint } = agent;
    if (install === undefined && hint === undefined) return undefined;
    const installing = installer.installing(agent.id);
    const blocked = install === undefined ? undefined : installer.blocked();
    const error = installer.lastError(agent.id);
    return {
      installable: install !== undefined,
      canInstall: install !== undefined && blocked === undefined && !installing,
      managed: install !== undefined && installer.managedCommand(agent.id, install) !== null,
      installing,
      ...(blocked === undefined ? {} : { installBlocked: blocked }),
      ...(error === undefined ? {} : { installError: error }),
      ...(install === undefined ? {} : { package: install.package, version: install.version }),
      ...(hint?.command === undefined ? {} : { installCommand: hint.command }),
      ...(hint?.url === undefined ? {} : { documentationUrl: hint.url }),
    };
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
            readVersion: (cwd) => readVersion(file, args, cwd, env),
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

  const keyOf = (agent: AgentDef): string => `${agent.kind}\0${launchCommand(agent).join("\0")}`;

  /** 状态:关着、没装(每次现算)优先,其次是上次检查的结果;还没检查过就当作好的(装着就行),等第一次检查来修正。 */
  function healthOf(agent: AgentDef): HealthView {
    const cached = healths.get(agent.id);
    const last = cached?.key === keyOf(agent) ? cached.health : undefined;
    const base = {
      auth: last?.auth ?? ("unknown" as const),
      version: last?.version ?? null,
      checkedAt: last?.checkedAt ?? null,
    };
    if (!isEnabled(agent.id)) return { ...base, status: "disabled" };
    if (!availableOf(agent))
      return {
        status: "error",
        auth: "unknown",
        version: null,
        message: `Command not found: ${agent.command[0] ?? ""}`,
        checkedAt: base.checkedAt,
      };
    if (last === undefined) return { ...base, status: "ready" };
    return { ...base, status: last.status, ...(last.message ? { message: last.message } : {}) };
  }

  const infoOf = (agent: AgentDef): AgentInfo => {
    const { models, favorites } = pickerModels(getAgentModelState(db, agent.id));
    const setup = setupOf(agent);
    return {
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      command: isDemo(agent) ? [] : agent.command,
      builtin: agent.builtin,
      installed: availableOf(agent),
      enabled: isEnabled(agent.id),
      ...healthOf(agent),
      ...(setup === undefined ? {} : { setup }),
      capabilities: adapterFor(agent).capabilities,
      models,
      favoriteModels: favorites,
    };
  };

  /** 能用来开新对话:开着、装着、没起不来、没确认过"没登录"。 */
  const usable = (agent: AgentDef): boolean => {
    const { status, auth } = healthOf(agent);
    return status === "ready" || (status === "warning" && auth !== "unauthenticated");
  };

  /** 开着且好的第一个(demo 只在别的都不行时才用);全都关了就退回 demo,由 decide 拒绝。 */
  function defaultId(): string {
    const enabled = all().filter((agent) => isEnabled(agent.id));
    return (
      enabled.find((agent) => !isDemo(agent) && usable(agent))?.id ??
      enabled.find(isDemo)?.id ??
      enabled[0]?.id ??
      DEMO_AGENT_ID
    );
  }

  async function check(
    agent: AgentDef,
    deep: boolean,
    deferFailure: boolean,
  ): Promise<{ info: AgentInfo; deferred: boolean }> {
    if (!isEnabled(agent.id) || !availableOf(agent) || isDemo(agent))
      return { info: infoOf(agent), deferred: false };
    const key = keyOf(agent);
    const before = healths.get(agent.id);
    let health: Health;
    try {
      const result = await adapterFor(agent).inspect({ cwd: tmpdir(), deep });
      health = {
        status: result.auth === "unauthenticated" ? "warning" : "ready",
        auth: result.auth,
        version: result.version,
        message: result.message,
        checkedAt: nowIso(),
      };
    } catch (error) {
      // 后台检查里,原本好的 agent 偶尔一次失败多半是暂时的:先不显示,让调用方稍后重查
      if (deferFailure && before?.key === key && before.health.status === "ready")
        return { info: infoOf(agent), deferred: true };
      health = {
        status: "error",
        auth: "unknown",
        version: null,
        message: brief(error),
        checkedAt: nowIso(),
      };
    }
    // 检查期间命令被改了:这份结果属于旧命令,不要覆盖
    if (key === keyOf(agent)) healths.set(agent.id, { key, health });
    return { info: infoOf(agent), deferred: false };
  }

  return {
    get(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      return agent === undefined ? null : { agent, adapter: adapterFor(agent) };
    },
    isEnabled,
    defaultId,
    list: () => ({ agents: all().map(infoOf), defaultAgentId: defaultId() }),
    refresh(agentId, { deep = false, deferFailure = false } = {}) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) return Promise.reject(new Error("Unknown agent."));
      // 同一个 agent 同样的检查同一时刻只做一次
      const slot = `${agentId}\0${deep}\0${deferFailure}`;
      let running = checks.get(slot);
      if (running === undefined) {
        running = check(agent, deep, deferFailure).finally(() => checks.delete(slot));
        checks.set(slot, running);
      }
      return running;
    },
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
      healths.delete(agentId);
      deleteAgentModels(db, agentId);
      db.prepare("DELETE FROM agent_settings WHERE agent_id = ?").run(agentId);
    },
    async install(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      if (agent.install === undefined) throw new Error("zulv cannot install this provider.");
      await installer.install(agent.id, agent.install);
      // 装好后马上检查一次:拿版本,确认能起来
      return (await check(agent, false, false)).info;
    },
    cancelInstall(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      installer.cancel(agent.id);
      return infoOf(agent);
    },
    removeInstall(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      if (agent.install === undefined) throw new Error("zulv did not install this provider.");
      installer.remove(agent.id);
      healths.delete(agent.id);
      return infoOf(agent);
    },
    setEnabled(agentId, enabled) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      db.prepare(
        `INSERT INTO agent_settings (agent_id, enabled) VALUES (?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET enabled = excluded.enabled`,
      ).run(agentId, enabled ? 1 : 0);
      return infoOf(agent);
    },
  };
}
