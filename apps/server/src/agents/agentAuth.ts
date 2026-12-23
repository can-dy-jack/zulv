import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import * as nodePty from "@lydell/node-pty";
import { launchSpec, ptyLaunch } from "@zulv/provider-core/server/launch";
import type {
  AgentAuthInteraction,
  AgentAuthMethod,
  AgentAuthPhase,
  AgentAuthResponse,
  AgentAuthState,
} from "@zulv/contracts";
import { AcpConnection } from "@zulv/provider-acp/server/connection";
import type { AgentRegistry, LaunchSpec } from "./agents.ts";

/**
 * 在应用内登录 ACP Provider:读 agent 在 `initialize` 里声明的 authMethods,
 * 按类型走 —— `agent`:调 `authenticate`(期间 agent 可能请求打开一个链接,要用户同意);
 * `terminal`:在服务端的 pty 里跑它的登录命令,用户在界面里的终端操作;
 * `env_var`:凭据走 Provider 的环境变量,这里只负责验证。每种方式结束后都开一个临时会话确认真的登录了。
 */
const DISCOVER_TIMEOUT_MS = 20_000;
const VERIFY_TIMEOUT_MS = 30_000;
const LOGOUT_TIMEOUT_MS = 30_000;
const FLOW_TIMEOUT_MS = 10 * 60_000;
const OUTPUT_TAIL_CHARS = 16_384;
const MAX_METHODS = 32;
const MAX_TERMINAL_INPUT = 4096;
const MESSAGE_CHARS = 500;

export interface PtyProcess {
  onData(listener: (data: string) => void): void;
  onExit(listener: (exitCode: number) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
}

export type SpawnPty = (
  file: string,
  args: ReadonlyArray<string>,
  options: { cwd: string; env: Record<string, string>; cols: number; rows: number },
) => PtyProcess;

export const defaultSpawnPty: SpawnPty = (file, args, { cwd, env, cols, rows }) => {
  // pty 自己拼命令行、不认 Node 的 shell 选项:Windows 的 .cmd 要显式的 cmd.exe 形式(见 launchSpec)
  const launch = ptyLaunch(launchSpec(file, args), env);
  const child = nodePty.spawn(launch.command, [...launch.args], {
    name: "xterm-256color",
    cols,
    rows,
    cwd,
    env,
  });
  return {
    onData: (listener) => void child.onData(listener),
    onExit: (listener) => void child.onExit(({ exitCode }) => listener(exitCode)),
    write: (data) => child.write(data),
    resize: (c, r) => {
      try {
        child.resize(c, r);
      } catch {
        // 已经退出
      }
    },
    kill: () => {
      try {
        child.kill();
      } catch {
        // 已经退出
      }
    },
  };
};

interface RawMethod {
  readonly method: AgentAuthMethod;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
}

interface Discovery {
  readonly key: string;
  readonly methods: ReadonlyArray<RawMethod>;
  readonly canLogout: boolean;
}

interface Flow {
  readonly id: string;
  phase: AgentAuthPhase;
  message: string | null;
  interaction: AgentAuthInteraction | null;
  respond: ((response: AgentAuthResponse) => void) | null;
  cancelled: boolean;
  readonly cleanups: Array<() => void>;
}

interface Slot {
  discovery: Discovery | null;
  discovering: Promise<Discovery> | null;
  flow: Flow | null;
}

export interface AgentAuth {
  state(agentId: string): Promise<AgentAuthState>;
  start(agentId: string, methodId: string): Promise<AgentAuthState>;
  respond(
    agentId: string,
    flowId: string,
    interactionId: string,
    response: AgentAuthResponse,
  ): AgentAuthState;
  cancel(agentId: string): AgentAuthState;
  logout(agentId: string): Promise<AgentAuthState>;
  /** 服务端关闭:结束所有进行中的登录(杀掉进程)。 */
  closeAll(): void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const brief = (error: unknown): string => {
  const text = (error instanceof Error ? error.message : String(error)).trim();
  return text.length > MESSAGE_CHARS ? `${text.slice(0, MESSAGE_CHARS)}…` : text;
};

/** 没登录:ACP 规定用 -32000(auth_required)回答。 */
const isAuthError = (error: unknown): boolean =>
  error instanceof Error && /^-32000\b|\bauth(entication|orization)?\b/i.test(error.message);

function httpsLink(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 2048) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === ""
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}

function stringRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isRecord(value))
    for (const [key, item] of Object.entries(value)) if (typeof item === "string") out[key] = item;
  return out;
}

/** 把 agent 声明的 authMethods 规范成界面用的(丢掉格式不对的)。 */
export function normalizeAuthMethods(raw: unknown): RawMethod[] {
  if (!Array.isArray(raw)) return [];
  const methods: RawMethod[] = [];
  for (const entry of raw.slice(0, MAX_METHODS)) {
    if (!isRecord(entry) || typeof entry.id !== "string") continue;
    const id = entry.id.trim();
    if (id === "" || id.length > 128) continue;
    const name =
      typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : id;
    const description =
      typeof entry.description === "string" && entry.description.trim() !== ""
        ? entry.description.trim().slice(0, 1024)
        : null;
    const type =
      entry.type === "terminal" ? "terminal" : entry.type === "env_var" ? "env_var" : "agent";
    const vars =
      type === "env_var" && Array.isArray(entry.vars)
        ? entry.vars.flatMap((variable: unknown) =>
            isRecord(variable) && typeof variable.name === "string" && variable.name !== ""
              ? [
                  {
                    name: variable.name.slice(0, 128),
                    label:
                      typeof variable.label === "string" && variable.label !== ""
                        ? variable.label.slice(0, 256)
                        : variable.name.slice(0, 128),
                    secret: variable.secret !== false,
                    optional: variable.optional === true,
                  },
                ]
              : [],
          )
        : [];
    const link = type === "env_var" ? httpsLink(entry.link) : undefined;
    methods.push({
      method: {
        id,
        name: name.slice(0, 256),
        description,
        type,
        ...(type === "env_var" ? { envVars: vars.slice(0, 16) } : {}),
        ...(link === undefined ? {} : { link }),
      },
      args: Array.isArray(entry.args)
        ? entry.args.filter((arg: unknown): arg is string => typeof arg === "string")
        : [],
      env: stringRecord(entry.env),
    });
  }
  return methods;
}

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  auth: { terminal: true },
  elicitation: { url: {} },
  // 兼容沿用 ACP `_meta["terminal-auth"]` 约定的 agent(如 Mistral Vibe 的 `vibe-setup`)
  _meta: { "terminal-auth": true },
};

interface InitializeResult {
  readonly authMethods?: unknown;
  readonly agentCapabilities?: {
    readonly auth?: { readonly logout?: unknown } | null;
    readonly sessionCapabilities?: { readonly delete?: unknown; readonly close?: unknown };
  };
}

const connect = (spec: LaunchSpec, onStderr?: (chunk: string) => void): AcpConnection =>
  new AcpConnection({
    command: spec.command,
    args: spec.args,
    cwd: tmpdir(),
    ...(Object.keys(spec.env).length === 0 ? {} : { env: spec.env }),
    ...(onStderr === undefined ? {} : { onStderr }),
  });

const ANSI_PATTERN = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const URL_PATTERN = /https:\/\/[^\s"'<>`\])}]+/g;
const MAX_STDERR_SCAN = 8192;

/** 从 agent 的 stderr 里找登录链接(有的 agent 自己开浏览器,失败时只把链接打在 stderr 上)。 */
export function loginLinkIn(text: string): string | undefined {
  const matches = text.replace(ANSI_PATTERN, "").match(URL_PATTERN) ?? [];
  for (const candidate of matches.reverse()) {
    const link = httpsLink(candidate.replace(/[.,;:]+$/, ""));
    if (link !== undefined) return link;
  }
  return undefined;
}

const initialize = (connection: AcpConnection): Promise<InitializeResult> =>
  connection
    .request<InitializeResult | null>("initialize", {
      protocolVersion: 1,
      clientCapabilities: CLIENT_CAPABILITIES,
    })
    .then((result) => result ?? {});

/** 限时执行;超时就关掉连接让里面的请求失败,抛 `timeoutMessage`。 */
async function withConnection<T>(
  spec: LaunchSpec,
  timeoutMs: number,
  timeoutMessage: string,
  task: (connection: AcpConnection) => Promise<T>,
): Promise<T> {
  const connection = connect(spec);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    connection.close();
  }, timeoutMs);
  try {
    return await task(connection);
  } catch (error) {
    throw timedOut ? new Error(timeoutMessage) : error;
  } finally {
    clearTimeout(timer);
    connection.close();
  }
}

export interface AgentAuthOptions {
  readonly agents: Pick<AgentRegistry, "get" | "launchSpec" | "refresh">;
  readonly spawnPty?: SpawnPty;
}

export function createAgentAuth({
  agents,
  spawnPty = defaultSpawnPty,
}: AgentAuthOptions): AgentAuth {
  const slots = new Map<string, Slot>();
  const slotOf = (agentId: string): Slot => {
    let slot = slots.get(agentId);
    if (slot === undefined) {
      slot = { discovery: null, discovering: null, flow: null };
      slots.set(agentId, slot);
    }
    return slot;
  };

  const specOf = (agentId: string): LaunchSpec => {
    if (agents.get(agentId) === null) throw new Error("Unknown agent.");
    const spec = agents.launchSpec(agentId);
    if (spec === null) throw new Error("The provider is not installed.");
    return spec;
  };

  const snapshot = (agentId: string, supported: boolean): AgentAuthState => {
    const slot = slots.get(agentId);
    const { flow, discovery } = slot ?? { flow: null, discovery: null };
    return {
      agentId,
      supported,
      phase: flow?.phase ?? "idle",
      flowId: flow?.id ?? null,
      message: flow?.message ?? null,
      methods: discovery?.methods.map((entry) => entry.method) ?? [],
      canLogout: discovery?.canLogout ?? false,
      interaction: flow?.interaction ?? null,
    };
  };

  const supportedBy = (agentId: string): boolean =>
    agents.get(agentId)?.agent.kind === "acp" && agents.get(agentId)?.agent.id !== "demo";

  /** 读 agent 的登录方式;命令或环境变了才重读。 */
  async function discover(agentId: string, spec: LaunchSpec): Promise<Discovery> {
    const slot = slotOf(agentId);
    if (slot.discovery?.key === spec.key) return slot.discovery;
    slot.discovering ??= withConnection(
      spec,
      DISCOVER_TIMEOUT_MS,
      "The provider did not answer in time.",
      async (connection) => {
        const init = await initialize(connection);
        return {
          key: spec.key,
          methods: normalizeAuthMethods(init.authMethods),
          canLogout: init.agentCapabilities?.auth?.logout != null,
        } satisfies Discovery;
      },
    )
      .then((discovery) => {
        slot.discovery = discovery;
        return discovery;
      })
      .finally(() => {
        slot.discovering = null;
      });
    return slot.discovering;
  }

  /** 开一个临时会话确认真的登录了(session/new 成功),再关掉。 */
  const verify = (spec: LaunchSpec): Promise<void> =>
    withConnection(
      spec,
      VERIFY_TIMEOUT_MS,
      "Checking the sign-in timed out.",
      async (connection) => {
        const init = await initialize(connection);
        try {
          const created = await connection.request<{ sessionId: string }>("session/new", {
            cwd: tmpdir(),
            mcpServers: [],
          });
          const capabilities = init.agentCapabilities?.sessionCapabilities;
          const discard =
            capabilities?.delete !== undefined
              ? "session/delete"
              : capabilities?.close !== undefined
                ? "session/close"
                : null;
          if (discard !== null)
            await connection.request(discard, { sessionId: created.sessionId }).catch(() => {});
        } catch (error) {
          if (isAuthError(error)) throw new Error("The provider is still not signed in.");
          throw error;
        }
      },
    );

  const finishFailed = (flow: Flow, error: unknown) => {
    if (flow.cancelled || flow.phase === "failed") return;
    flow.phase = "failed";
    flow.message = brief(error);
    flow.interaction = null;
    flow.respond = null;
  };

  async function runAgentMethod(flow: Flow, spec: LaunchSpec, methodId: string): Promise<void> {
    let scanned = "";
    let offered: string | undefined;
    const connection = connect(spec, (chunk) => {
      // 链接可能被拆在两块里,留尾巴再扫;agent 自己的 elicitation 优先,已经有交互就不覆盖
      scanned = (scanned + chunk).slice(-MAX_STDERR_SCAN);
      const link = loginLinkIn(scanned);
      if (link === undefined || link === offered || flow.interaction !== null) return;
      if (flow.phase !== "waiting") return;
      offered = link;
      const id = `stderr-link-${randomUUID()}`;
      flow.interaction = { type: "browser", id, url: link, message: "" };
      flow.respond = (response) => {
        if (response.type !== "browser") return;
        flow.interaction = null;
        flow.respond = null;
      };
    });
    flow.cleanups.push(() => connection.close());
    connection.onRequest(async (message, reply) => {
      const params = message.params ?? {};
      if (message.method !== "elicitation/create" || params.mode !== "url")
        throw new Error(`Unsupported request: ${message.method}`);
      const url = typeof params.url === "string" ? params.url : "";
      const elicitationId = typeof params.elicitationId === "string" ? params.elicitationId : "";
      if (!/^https?:\/\//i.test(url) || elicitationId === "" || elicitationId.length > 128)
        return reply({ action: "decline" });
      offered = url;
      const consent = await new Promise<boolean>((resolve) => {
        flow.cleanups.push(() => resolve(false));
        flow.interaction = {
          type: "browser",
          id: elicitationId,
          url,
          message: typeof params.message === "string" ? params.message.slice(0, 1024) : "",
        };
        flow.respond = (response) => {
          if (response.type !== "browser") return;
          flow.interaction = null;
          flow.respond = null;
          resolve(response.action === "accept");
        };
      });
      reply({ action: consent ? "accept" : "decline" });
    });
    await initialize(connection);
    flow.phase = "waiting";
    flow.message = null;
    await connection.request("authenticate", { methodId });
    connection.close();
  }

  async function runTerminalMethod(flow: Flow, spec: LaunchSpec, method: RawMethod): Promise<void> {
    const proc = spawnPty(spec.command, [...spec.args, ...method.args], {
      cwd: tmpdir(),
      env: {
        ...(process.env as Record<string, string>),
        ...spec.env,
        ...method.env,
        TERM: "xterm-256color",
        COLORTERM: "truecolor",
      },
      cols: 80,
      rows: 24,
    });
    flow.cleanups.push(() => proc.kill());
    let total = 0;
    let tail = "";
    const id = "terminal";
    proc.onData((data) => {
      total += data.length;
      tail = (tail + data).slice(-OUTPUT_TAIL_CHARS);
      if (flow.phase === "waiting")
        flow.interaction = { type: "terminal", id, output: tail, outputOffset: total };
    });
    flow.phase = "waiting";
    flow.message = null;
    flow.interaction = { type: "terminal", id, output: "", outputOffset: 0 };
    flow.respond = (response) => {
      if (response.type !== "terminal") return;
      if (response.data !== undefined && response.data.length <= MAX_TERMINAL_INPUT)
        proc.write(response.data);
      if (response.cols !== undefined && response.rows !== undefined)
        proc.resize(response.cols, response.rows);
    };
    const code = await new Promise<number>((resolve) => proc.onExit(resolve));
    if (flow.cancelled) return;
    if (code !== 0) {
      const lines = stripVTControlCharacters(tail)
        .split("\n")
        .map((line) => line.slice(line.lastIndexOf("\r") + 1).trim())
        .filter(Boolean)
        .slice(-5)
        .join(" ");
      throw new Error(
        `The login command did not finish successfully${lines === "" ? "." : `: ${lines}`}`,
      );
    }
  }

  async function run(agentId: string, flow: Flow, spec: LaunchSpec, method: RawMethod) {
    const timer = setTimeout(() => {
      finishFailed(flow, new Error("Signing in timed out."));
      cancelFlow(flow);
    }, FLOW_TIMEOUT_MS);
    flow.cleanups.push(() => clearTimeout(timer));
    try {
      if (method.method.type === "agent") await runAgentMethod(flow, spec, method.method.id);
      else if (method.method.type === "terminal") await runTerminalMethod(flow, spec, method);
      if (flow.cancelled) return;
      flow.phase = "verifying";
      flow.message = null;
      flow.respond = null;
      await verify(spec);
      // 先刷新状态再报成功:界面看到成功时,Provider 的登录状态已经是新的
      await agents.refresh(agentId, { deep: true }).catch(() => {});
      if (flow.cancelled) return;
      flow.phase = "succeeded";
      flow.interaction = null;
    } catch (error) {
      finishFailed(flow, error);
    } finally {
      clearTimeout(timer);
      for (const cleanup of flow.cleanups.splice(0)) cleanup();
    }
  }

  function cancelFlow(flow: Flow) {
    for (const cleanup of flow.cleanups.splice(0)) cleanup();
  }

  const active = (flow: Flow | null): flow is Flow =>
    flow !== null && ["starting", "waiting", "verifying"].includes(flow.phase);

  return {
    async state(agentId) {
      if (!supportedBy(agentId)) return snapshot(agentId, false);
      const spec = agents.launchSpec(agentId);
      if (spec === null) throw new Error("The provider is not installed.");
      // 登录进行中不重读(会多 spawn 一个进程)
      if (!active(slotOf(agentId).flow)) await discover(agentId, spec);
      return snapshot(agentId, true);
    },

    async start(agentId, methodId) {
      if (!supportedBy(agentId)) throw new Error("This provider cannot sign in from here.");
      const slot = slotOf(agentId);
      if (active(slot.flow)) return snapshot(agentId, true);
      const spec = specOf(agentId);
      const discovery = await discover(agentId, spec);
      const method = discovery.methods.find((entry) => entry.method.id === methodId);
      if (method === undefined)
        throw new Error("The provider no longer offers this sign-in method.");
      const flow: Flow = {
        id: randomUUID(),
        phase: "starting",
        message: null,
        interaction: null,
        respond: null,
        cancelled: false,
        cleanups: [],
      };
      slot.flow = flow;
      void run(agentId, flow, spec, method);
      return snapshot(agentId, true);
    },

    respond(agentId, flowId, interactionId, response) {
      const flow = slots.get(agentId)?.flow ?? null;
      if (!active(flow) || flow.id !== flowId || flow.interaction?.id !== interactionId)
        throw new Error("This sign-in step is no longer waiting for an answer.");
      flow.respond?.(response);
      return snapshot(agentId, true);
    },

    cancel(agentId) {
      const flow = slots.get(agentId)?.flow ?? null;
      if (active(flow)) {
        flow.cancelled = true;
        flow.phase = "cancelled";
        flow.message = null;
        flow.interaction = null;
        flow.respond = null;
        cancelFlow(flow);
      }
      return snapshot(agentId, supportedBy(agentId));
    },

    async logout(agentId) {
      if (!supportedBy(agentId)) throw new Error("This provider cannot sign out from here.");
      const spec = specOf(agentId);
      if (active(slotOf(agentId).flow)) throw new Error("Finish or cancel the sign-in first.");
      await withConnection(
        spec,
        LOGOUT_TIMEOUT_MS,
        "Signing out timed out.",
        async (connection) => {
          const init = await initialize(connection);
          if (init.agentCapabilities?.auth?.logout == null)
            throw new Error("This provider does not support signing out.");
          await connection.request("logout", {});
        },
      );
      slotOf(agentId).flow = null;
      await agents.refresh(agentId, { deep: true }).catch(() => {});
      return snapshot(agentId, true);
    },

    closeAll() {
      for (const slot of slots.values()) {
        const flow = slot.flow;
        if (flow !== null) {
          flow.cancelled = true;
          cancelFlow(flow);
        }
      }
    },
  };
}
