import type { ThreadWorktree } from "@zulv/contracts";
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import { ref } from "./messages.ts";
import type { OutboxRow } from "./outbox.ts";
import type { Ingestor } from "./provider/ingestor.ts";
import { renderHandoff, withHandoff } from "./provider/handoff.ts";
import { AgentDisabledError, AgentMissingError, type Sessions } from "./provider/sessions.ts";
import {
  getRun,
  getRuntimeRequest,
  getThread,
  getTurnItem,
  listThreadItems,
} from "./projection.ts";
import { ensureThreadCwd, getProject } from "./projects.ts";
import type { Sink } from "./sink.ts";
import type { Terminals } from "./terminals.ts";
import { removeWorktree } from "./worktree.ts";
import { deleteThreadCheckpointRefs } from "./checkpoint.ts";
import type { Executors } from "./worker.ts";

/** 检查点服务的接缝(M10 实现)。 */
export interface CheckpointService {
  captureBaseline(input: { threadId: string; runOrdinal: number; cwd: string }): Promise<void>;
  captureFinal(runId: string): Promise<void>;
}

export interface ExecutorDeps {
  readonly terminals: Terminals;
  /** worktree 的存放根目录:删除时只允许动这里面的目录。 */
  readonly worktreeRoot: string;
  readonly db: Db;
  readonly sink: Sink;
  readonly sessions: Sessions;
  readonly ingestor: Ingestor;
  readonly checkpoints?: CheckpointService | undefined;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createExecutors({
  terminals,
  worktreeRoot,
  db,
  sink,
  sessions,
  ingestor,
  checkpoints,
}: ExecutorDeps): Executors {
  return {
    // 发出 prompt 就返回,不等回合结束;结束走适配器事件流 → ingestor。
    "provider-turn.start": async ({ runId }: { runId: string }) => {
      const run = getRun(db, runId);
      if (run === null || run.status !== "starting") return;
      const thread = getThread(db, run.threadId);
      const userItem = getTurnItem(db, run.userItemId);
      if (thread === null || userItem === null) {
        ingestor.finishRun(run.threadId, runId, "failed", ref("run.threadMissing"));
        return;
      }

      let ready;
      try {
        ready = await ensureThreadCwd(db, thread);
      } catch (error) {
        ingestor.finishRun(
          thread.id,
          runId,
          "failed",
          ref(thread.worktree === undefined ? "run.cwdFailed" : "run.worktreeFailed", {
            detail: message(error),
          }),
        );
        return;
      }

      let ensured;
      try {
        ensured = await sessions.ensure(thread.id, thread.cwd);
      } catch (error) {
        ingestor.finishRun(
          thread.id,
          runId,
          "failed",
          error instanceof AgentMissingError
            ? ref("run.agentMissing", { agent: error.agentId })
            : error instanceof AgentDisabledError
              ? ref("run.agentDisabled", { agent: error.agentId })
              : ref("run.agentStartFailed", { detail: message(error) }),
        );
        return;
      }
      // 线程中途换过模型:活着的会话要先切过去,这个回合才用新模型(刚开的会话已经在用它,这里什么都不做)
      if (thread.modelId !== undefined) {
        try {
          await ensured.session.setModel(thread.modelId);
        } catch (error) {
          ingestor.finishRun(
            thread.id,
            runId,
            "failed",
            ref("run.agentStartFailed", { detail: message(error) }),
          );
          return;
        }
      }
      if (getRun(db, runId)?.status !== "starting") return;

      try {
        await checkpoints?.captureBaseline({
          threadId: thread.id,
          runOrdinal: run.ordinal,
          cwd: thread.cwd,
        });
      } catch (error) {
        console.warn("baseline checkpoint failed", error);
      }

      ingestor.beginRun(thread.id, runId);
      // worktree 的创建后脚本失败:提示一下,但 run 照常(worktree 已建好,重发也不会重跑脚本)
      if (ready.setupFailed !== undefined)
        ingestor.notice(
          thread.id,
          runId,
          ref("worktree.setupFailed", { detail: ready.setupFailed }),
        );
      const started = sink.writeIfRunActive(thread.id, runId, (current) =>
        current.status !== "starting"
          ? null
          : {
              events: [
                {
                  type: "run.updated",
                  threadId: thread.id,
                  occurredAt: nowIso(),
                  payload: { ...current, status: "running", startedAt: nowIso() },
                },
              ],
            },
      );
      if (!started) return;

      // 新会话接不回此前的对话(换了 Provider,或旧会话没了):把此前的对话作为上下文随这条消息交给它
      const handoff =
        ensured.created && !ensured.resumed && run.ordinal > 1
          ? renderHandoff(listThreadItems(db, thread.id), runId)
          : null;
      if (ensured.created && run.ordinal > 1)
        ingestor.notice(
          thread.id,
          runId,
          ref(
            ensured.resumed
              ? "session.resumed"
              : handoff === null
                ? "session.fresh"
                : "session.handoff",
          ),
        );
      try {
        ensured.session.startTurn({
          runId,
          text: handoff === null ? userItem.text : withHandoff(handoff, userItem.text),
        });
      } catch (error) {
        ingestor.finishRun(thread.id, runId, "failed", message(error));
      }
    },

    "provider-turn.interrupt": async ({ runId }: { runId: string }) => {
      const run = getRun(db, runId);
      if (run === null || run.status === "completed" || run.status === "failed") return;
      if (run.status === "interrupted") return;
      sessions.interrupt(run.threadId, runId);
    },

    "runtime-request.respond": async ({
      requestId,
      optionId,
    }: {
      requestId: string;
      optionId: string;
    }) => {
      const request = getRuntimeRequest(db, requestId);
      if (request === null) return;
      const session = sessions.get(request.threadId);
      if (session === undefined) {
        sink.write(request.threadId, [
          {
            type: "runtime-request.updated",
            threadId: request.threadId,
            occurredAt: nowIso(),
            payload: { ...request, status: "cancelled" },
          },
        ]);
        return;
      }
      session.respondToRequest({
        nativeKey: request.id.slice(request.runId.length + 1),
        optionId,
      });
    },

    // 线程删除后的善后。每一步都幂等(重试、重启后重放都安全)。
    "thread.cleanup": async ({
      threadId,
      projectId,
      worktree,
      discardWorktree,
    }: {
      threadId: string;
      projectId: string;
      worktree?: ThreadWorktree;
      discardWorktree: boolean;
    }) => {
      await sessions.closeThread(threadId);
      terminals.close(threadId);
      const project = getProject(db, projectId);
      if (project === null || !project.isGit) return;
      await deleteThreadCheckpointRefs(project.rootPath, threadId);
      if (worktree !== undefined && discardWorktree)
        await removeWorktree(project.rootPath, threadId, worktree, worktreeRoot);
    },

    "checkpoint.capture": async ({ runId }: { runId: string }) => {
      await checkpoints?.captureFinal(runId);
    },
  };
}

/** 副作用永久失败时,把失败写回领域状态。 */
export function createFailureHandler(ingestor: Ingestor) {
  return (row: OutboxRow, error: unknown): void => {
    if (row.effect_type === "provider-turn.start") {
      const { runId } = JSON.parse(row.payload_json) as { runId: string };
      ingestor.finishRun(row.thread_id, runId, "failed", message(error));
    } else console.error(`effect ${row.effect_type} failed`, error);
  };
}
