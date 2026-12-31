import {
  isActiveRunStatus,
  isInlineImage,
  type Command,
  type DomainEvent,
  type EffectRequest,
  type Run,
  type Thread,
  type ThreadProjection,
  type ThreadWorktree,
} from "@zulv/contracts";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentResolver } from "../agents/agents.ts";
import type { AttachmentStore } from "../threads/attachments.ts";
import type { Bus } from "./bus.ts";
import { decide } from "./decide.ts";
import { nowIso, tx, type Db } from "../persistence/db.ts";
import {
  appendEvent,
  getReceipt,
  insertReceipt,
  latestSequence,
  type Receipt,
  type StoredEvent,
} from "./eventLog.ts";
import { cancelUnsettled, enqueue } from "./outbox.ts";
import { applyEvent, getRun, getThread, loadProjection } from "./projection.ts";
import { getProject, gitPrefix } from "../workspace/projects.ts";
import { forkProviderSessions } from "../provider/providerSessions.ts";

/** 分支线程:有详情的工具条目把详情复制到新 id 下。 */
function copyToolDetails(db: Db, ids: ReadonlyMap<string, string>, threadId: string): void {
  const insert = db.prepare(
    `INSERT OR IGNORE INTO tool_details (turn_item_id, thread_id, payload_json)
     SELECT ?, ?, payload_json FROM tool_details WHERE turn_item_id = ?`,
  );
  for (const [from, to] of ids) insert.run(to, threadId, from);
}

/**
 * 分支线程:源线程能原生分支的 agent 会话记成"复制过来"(`forkProviderSessions`)。复制过来的 run 的
 * 旧序号 → 新序号和 decide 的复制规则一致:跳过被取消的,重新编号。
 */
function forkNativeSessions(
  db: Db,
  source: ThreadProjection,
  threadId: string,
  throughRunId: string,
  ids: ReadonlyMap<string, string>,
): void {
  const through = source.runs.find((run) => run.id === throughRunId);
  if (through === undefined) return;
  const copied = source.runs
    .filter((run) => run.ordinal <= through.ordinal && run.status !== "cancelled")
    .sort((a, b) => a.ordinal - b.ordinal);
  forkProviderSessions(db, {
    sourceThreadId: source.thread.id,
    threadId,
    throughOrdinal: through.ordinal,
    runIds: ids,
    ordinals: new Map(copied.map((run, index) => [run.ordinal, index + 1])),
  });
}

/** 没指定就用默认 agent;不认识的 id 为 null,关掉的带上 agentDisabled(decide 会拒绝)。 */
const agentContext = (agents: AgentResolver, requested: string | undefined) => {
  const id = requested ?? agents.defaultId();
  if (agents.get(id) === null) return { agentId: null };
  return { agentId: id, agentDisabled: !agents.isEnabled(id) };
};

export class CommandRejected extends Error {
  override readonly name = "CommandRejected";
}

export interface RunWrite {
  readonly events: ReadonlyArray<DomainEvent>;
  readonly effects?: ReadonlyArray<EffectRequest>;
}

/**
 * 事件、投影、回执、outbox 在同一个同步事务里提交;发布和唤醒 worker 发生在提交之后。
 * node:sqlite 是同步 API,Node 又是单线程,使"读状态 → 决策 → 写"中途不会被别的命令插入。
 */
export function createSink(
  db: Db,
  bus: Bus,
  options: {
    worktreeRoot?: string;
    agents?: AgentResolver;
    autoTitle?: boolean;
    attachments?: AttachmentStore;
    /** 某个 agent 的某个模型(null = agent 默认的)收不收图片;只有 agent 自己上报"不收"时才是 "no"。 */
    imageInput?: (agentId: string, modelId: string | null) => "yes" | "no" | "unknown";
  } = {},
) {
  const worktreeRoot = options.worktreeRoot ?? join(tmpdir(), "zulv-worktrees");
  const agents = options.agents;
  const attachmentContext = (command: Command, state: ReturnType<typeof loadProjection>) => {
    if (
      (command.type !== "message.dispatch" && command.type !== "thread.rewind") ||
      (command.attachments?.length ?? 0) === 0
    )
      return {};
    if (options.attachments === undefined) return {};
    const resolved = options.attachments.resolve(
      (command.attachments ?? []).map((attachment) => attachment.id),
      command.threadId,
    );
    if ("error" in resolved) return { attachmentError: resolved.error };
    const agentId = state?.thread.agentId ?? agents?.defaultId();
    // 只有图片会被模型拒收;文件只给路径,谁都能收
    const blocked =
      agentId !== undefined &&
      resolved.attachments.some(isInlineImage) &&
      options.imageInput?.(agentId, state?.thread.modelId ?? null) === "no";
    return { attachments: resolved.attachments, ...(blocked ? { imagesBlocked: true } : {}) };
  };
  const persist = (
    commandId: string | null,
    threadId: string,
    events: ReadonlyArray<DomainEvent>,
    effects: ReadonlyArray<EffectRequest>,
  ): StoredEvent[] => {
    const stored = events.map((event) => appendEvent(db, commandId, event));
    for (const item of stored) applyEvent(db, item.event);
    for (const effect of effects) enqueue(db, commandId, threadId, effect);
    return stored;
  };

  const publish = (stored: ReadonlyArray<StoredEvent>, hasEffects: boolean) => {
    bus.publish(stored);
    if (hasEffects) bus.notifyEffects();
  };

  const supportsGoal = (resolver: NonNullable<typeof agents>, agentId: string | undefined) =>
    resolver.get(agentId ?? resolver.defaultId())?.adapter.capabilities.goals === true;

  function dispatch(
    command: Command,
    verified: { readonly reusedWorktree?: ThreadWorktree } = {},
  ): { sequence: number } {
    const outcome = tx(db, (): { receipt: Receipt; stored: StoredEvent[]; effects: number } => {
      const existing = getReceipt(db, command.commandId);
      if (existing !== null) return { receipt: existing, stored: [], effects: 0 };

      const now = nowIso();
      const state = loadProjection(db, command.threadId);
      // 分支:多读一份源线程;复制过来的 run、条目、附件的新 id 在这里分配并记下映射
      const forkSource =
        command.type === "thread.fork" ? loadProjection(db, command.sourceThreadId) : null;
      const forkIds = new Map<string, string>();
      const project =
        command.type === "thread.create"
          ? getProject(db, command.projectId)
          : forkSource !== null
            ? getProject(db, forkSource.thread.projectId)
            : null;
      const decision = decide(state, command, {
        now,
        project,
        worktreeRoot,
        ...(verified.reusedWorktree === undefined
          ? {}
          : { reusedWorktree: verified.reusedWorktree }),
        autoTitle: options.autoTitle === true,
        ...(agents !== undefined && supportsGoal(agents, state?.thread.agentId)
          ? { goalSupported: true }
          : {}),
        ...attachmentContext(command, state),
        ...(command.type === "thread.fork"
          ? {
              fork: {
                source: forkSource,
                newId: (oldId: string) => {
                  let id = forkIds.get(oldId);
                  if (id === undefined) forkIds.set(oldId, (id = randomUUID()));
                  return id;
                },
              },
            }
          : {}),
        ...((command.type === "thread.create" || command.type === "thread.setAgent") &&
        agents !== undefined
          ? agentContext(agents, command.agentId)
          : {}),
        ...(command.type === "thread.create" &&
        command.worktree === true &&
        project !== null &&
        project.isGit
          ? { worktreeSubdir: gitPrefix(project.rootPath) }
          : {}),
      });
      const receiptBase = {
        commandId: command.commandId,
        threadId: command.threadId,
        commandType: command.type,
        acceptedAt: now,
      };
      if (!decision.ok) {
        const receipt = insertReceipt(db, {
          ...receiptBase,
          status: "rejected",
          resultSequence: latestSequence(db, command.threadId),
          error: decision.error,
        });
        return { receipt, stored: [], effects: 0 };
      }
      if (command.type === "message.dispatch" || command.type === "thread.rewind")
        for (const attachment of command.attachments ?? [])
          db.prepare("UPDATE attachments SET thread_id = ? WHERE id = ? AND thread_id IS NULL").run(
            command.threadId,
            attachment.id,
          );
      // 分支:附件各复制一份到新线程名下,工具详情跟着条目复制(都不进事件日志)
      if (command.type === "thread.fork" && forkIds.size > 0) {
        options.attachments?.cloneTo([...forkIds], command.threadId);
        copyToolDetails(db, forkIds, command.threadId);
      }
      // 分支:能原生分支的 agent 会话记一条"从源会话复制(必要时截断)",新线程第一回合时做
      if (command.type === "thread.fork" && forkSource !== null && command.throughRunId !== null)
        forkNativeSessions(db, forkSource, command.threadId, command.throughRunId, forkIds);
      for (const type of decision.cancelEffectTypes ?? [])
        cancelUnsettled(db, command.threadId, type);
      const stored = persist(
        command.commandId,
        command.threadId,
        decision.events,
        decision.effects,
      );
      const receipt = insertReceipt(db, {
        ...receiptBase,
        status: "accepted",
        resultSequence: stored.at(-1)?.sequence ?? latestSequence(db, command.threadId),
        error: null,
      });
      return { receipt, stored, effects: decision.effects.length };
    });

    if (outcome.receipt.status === "rejected")
      throw new CommandRejected(outcome.receipt.error ?? "Rejected.");
    publish(outcome.stored, outcome.effects > 0);
    return { sequence: outcome.receipt.resultSequence };
  }

  /** provider 和 worker 回写状态用:没有回执,其余相同。 */
  function write(
    threadId: string,
    events: ReadonlyArray<DomainEvent>,
    effects: ReadonlyArray<EffectRequest> = [],
  ): void {
    const stored = tx(db, () => persist(null, threadId, events, effects));
    publish(stored, effects.length > 0);
  }

  /**
   * 只在 run 仍活跃时写入:`build` 在事务内拿到最新的 run 实体,返回 null 表示放弃。
   * 用来挡掉已结束 run 的迟到事件。返回是否写入。
   */
  function writeIfRunActive(
    threadId: string,
    runId: string,
    build: (run: Run) => RunWrite | null,
  ): boolean {
    const outcome = tx(db, () => {
      const run = getRun(db, runId);
      if (run === null || !isActiveRunStatus(run.status)) return null;
      const result = build(run);
      if (result === null) return null;
      const effects = result.effects ?? [];
      return { stored: persist(null, threadId, result.events, effects), effects: effects.length };
    });
    if (outcome === null) return false;
    publish(outcome.stored, outcome.effects > 0);
    return true;
  }

  /**
   * 只在线程还在时写入:`build` 在事务内拿到最新的线程实体,返回 null 表示放弃。
   * 用来挡掉迟到的后台结果(例如线程已被删、标题又被改过)。返回是否写入。
   */
  function writeIfThread(threadId: string, build: (thread: Thread) => RunWrite | null): boolean {
    const outcome = tx(db, () => {
      const thread = getThread(db, threadId);
      if (thread === null) return null;
      const result = build(thread);
      if (result === null) return null;
      const effects = result.effects ?? [];
      return { stored: persist(null, threadId, result.events, effects), effects: effects.length };
    });
    if (outcome === null) return false;
    publish(outcome.stored, outcome.effects > 0);
    return true;
  }

  return { dispatch, write, writeIfRunActive, writeIfThread };
}

export type Sink = ReturnType<typeof createSink>;
