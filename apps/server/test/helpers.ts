import type { Command, ThreadProjection } from "@zulv/contracts";
import type { ProviderAdapter } from "@zulv/provider-core/server/adapter";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createBus } from "../src/orchestration/bus.ts";
import type { AgentRegistry } from "../src/agents/agents.ts";
import type { Core } from "../src/core.ts";
import {
  contextWindowOf,
  getAgentModelState,
  imageInputOf,
  pickerModels,
} from "../src/agents/agentModels.ts";
import { openDatabase, type Db } from "../src/persistence/db.ts";
import { loadProjection } from "../src/orchestration/projection.ts";
import { addProject } from "../src/workspace/projects.ts";
import { createAcpAdapter } from "@zulv/provider-acp/server/acpAdapter";
import { writePiMcpExtension } from "@zulv/provider-pi/server/mcpExtension";
import { createPiAdapter } from "@zulv/provider-pi/server/piAdapter";
import { createSink } from "../src/orchestration/sink.ts";

export function createCore() {
  const db = openDatabase(":memory:");
  const bus = createBus();
  const sink = createSink(db, bus);
  return { db, bus, sink };
}

export const tempDir = (prefix = "ade-test-"): string =>
  realpathSync(mkdtempSync(join(tmpdir(), prefix)));

let counter = 0;
export const id = (prefix: string): string => `${prefix}-${++counter}`;

export function createThread(core: Pick<Core, "db" | "sink">, cwd = tempDir()) {
  const project = addProject(core.db, cwd);
  const threadId = id("thread");
  core.sink.dispatch({
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId: project.id,
    title: "t",
  });
  return { project, threadId, cwd: project.rootPath };
}

export const messageCommand = (
  threadId: string,
  text = "hello",
  overrides: Partial<Extract<Command, { type: "message.dispatch" }>> = {},
): Extract<Command, { type: "message.dispatch" }> => ({
  type: "message.dispatch",
  commandId: id("cmd"),
  threadId,
  runId: id("run"),
  itemId: id("item"),
  text,
  ...overrides,
});

export const count = (db: DatabaseSync, table: string): number =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** 只有一个 agent 的注册表(id 就是适配器的 id),给 startCore 的 `agents` 用。 */
export const singleAgent =
  (adapter: ProviderAdapter, id = adapter.id, base?: string) =>
  (db: Db): AgentRegistry => {
    const agent = {
      id,
      name: id,
      kind: "acp" as const,
      command: [],
      builtin: true,
      ...(base === undefined ? {} : { base }),
      source: "builtin" as const,
      env: {},
      enabledByDefault: true,
    };
    const info = () => {
      const { models, favorites } = pickerModels(getAgentModelState(db, id));
      return {
        id: agent.id,
        name: agent.name,
        kind: agent.kind,
        command: agent.command,
        builtin: agent.builtin,
        source: agent.source,
        listed: true,
        envNames: [],
        installed: true,
        enabled: true,
        status: "ready" as const,
        auth: "unknown" as const,
        version: null,
        checkedAt: null,
        // 和真的注册表一样只给界面要的能力
        capabilities: {
          approvals: adapter.capabilities.approvals,
          ...(adapter.capabilities.planMode === undefined
            ? {}
            : { planMode: adapter.capabilities.planMode }),
        },
        models,
        favoriteModels: favorites,
      };
    };
    return {
      get: (agentId) => (agentId === id ? { agent, adapter } : null),
      isEnabled: () => true,
      defaultId: () => id,
      list: () => ({ agents: [info()], defaultAgentId: id }),
      quotaTargets: () => [],
      versionTargets: () => [],
      underlyingVersion: async () => null,
      packageTargets: () => [],
      registryVersion: async () => null,
      modelState: (agentId) => getAgentModelState(db, agentId),
      imageInput: (agentId, modelId) => imageInputOf(getAgentModelState(db, agentId), modelId),
      contextWindow: (agentId, modelId) =>
        contextWindowOf(getAgentModelState(db, agentId), modelId),
      modelCosts: async () => null,
      modelAllowances: async () => null,
      refresh: async () => ({ info: info(), deferred: false }),
      setEnabled: () => {
        throw new Error("Not supported in tests.");
      },
      reorder: () => {
        throw new Error("Not supported in tests.");
      },
      install: () => Promise.reject(new Error("Not supported in tests.")),
      cancelInstall: () => {
        throw new Error("Not supported in tests.");
      },
      toolInstalls: () => ({ dir: "", used: new Map(), busy: () => false }),
      removeInstall: () => {
        throw new Error("Not supported in tests.");
      },
      upgrade: () => Promise.reject(new Error("Not supported in tests.")),
      add: () => {
        throw new Error("Not supported in tests.");
      },
      save: () => {
        throw new Error("Not supported in tests.");
      },
      launchSpec: () =>
        base === undefined
          ? null
          : { kind: "acp" as const, command: "echo", args: [], env: {}, key: id },
      searchRegistry: () => Promise.reject(new Error("Not supported in tests.")),
      prepareRegistryAgent: () => Promise.reject(new Error("Not supported in tests.")),
      registryInstallProgress: () => null,
      getEnv: () => ({}),
      setEnv: () => {
        throw new Error("Not supported in tests.");
      },
      setProfile: () => {
        throw new Error("Not supported in tests.");
      },
      setColor: () => {
        throw new Error("Not supported in tests.");
      },
      setIcon: () => {
        throw new Error("Not supported in tests.");
      },
      remove: () => {
        throw new Error("Not supported in tests.");
      },
    };
  };

export const FAKE_AGENT = fileURLToPath(new URL("./fake-agent.ts", import.meta.url));

export const fakeAgentAdapter = (command = process.execPath, args: string[] = [FAKE_AGENT]) =>
  createAcpAdapter({
    connect: (cwd) => ({ command, args, cwd }),
    ...(args.includes("--turn-usage-models") || args.includes("--turn-usage-deepseek")
      ? { turnUsage: "by-model" as const }
      : args.includes("--turn-usage-opencode")
        ? { turnUsage: "separate-reasoning" as const }
        : args.includes("--turn-usage-grok")
          ? { turnUsage: "grok" as const }
          : args.includes("--turn-usage-vibe") || args.includes("--turn-usage-fx")
            ? { turnUsage: "cached-input" as const }
            : args.includes("--turn-usage")
              ? { turnUsage: "total" as const }
              : {}),
    ...(args.includes("--context-markdown") ? { contextInspect: "claude-markdown" as const } : {}),
    ...(args.some((arg) => arg.startsWith("--cursors=")) ? { branching: true } : {}),
    ...(args.includes("--mode-persists") ? { modePersistsGlobally: true } : {}),
    ...(args.includes("--goal=claude") ? { goalStop: "claude" as const } : {}),
    ...(args.includes("--goal=codex") ? { goalStop: "codex" as const } : {}),
    ...(args.includes("--kiro-credits") ? { kiroCredits: true } : {}),
    ...(args.includes("--qoder-credits")
      ? { qoderCredits: true, turnUsage: "by-model" as const }
      : {}),
  });

export const FAKE_PI = fileURLToPath(new URL("./fake-pi.ts", import.meta.url));

export const fakePiAdapter = (
  command = process.execPath,
  args: string[] = [FAKE_PI],
  sessionDir = tempDir("ade-pi-sessions-"),
  options: { mcp?: boolean } = {},
) =>
  createPiAdapter({
    spawn: (cwd, sessionId, _ephemeral, forkFrom) => ({
      command,
      args: [
        ...args,
        "--session-dir",
        sessionDir,
        "--session-id",
        sessionId,
        ...(forkFrom === undefined ? [] : ["--fork", forkFrom]),
      ],
      cwd,
    }),
    ...(options.mcp === true
      ? { mcpExtension: () => writePiMcpExtension(tempDir("ade-pi-extensions-")) }
      : {}),
  });

/** 等到某线程的投影满足条件;靠总线事件驱动,不轮询。超时只用来让失败的测试报错而不是挂住。 */
export function waitForProjection(
  core: Pick<Core, "db" | "bus">,
  threadId: string,
  predicate: (projection: ThreadProjection) => boolean,
  timeoutMs = 10_000,
): Promise<ThreadProjection> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const projection = loadProjection(core.db, threadId);
      if (projection !== null && predicate(projection)) {
        off();
        clearTimeout(timer);
        resolve(projection);
      }
    };
    const off = core.bus.on(threadId, check);
    const timer = setTimeout(() => {
      off();
      reject(
        new Error(
          `Timed out waiting for projection: ${JSON.stringify(loadProjection(core.db, threadId), null, 1)}`,
        ),
      );
    }, timeoutMs);
    check();
  });
}

export const ended = (p: ThreadProjection): boolean =>
  p.runs.length > 0 && p.runs.every((r) => !["starting", "running", "waiting"].includes(r.status));

export const runStatus = (p: ThreadProjection, runId: string) =>
  p.runs.find((r) => r.id === runId)?.status;
