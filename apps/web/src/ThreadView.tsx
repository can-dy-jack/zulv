import { createThreadStore } from "@zulv/client-runtime/threadStore";
import { isActiveRunStatus, type RuntimeRequest, type Run } from "@zulv/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { Composer } from "./Composer.tsx";
import { DiffPanel } from "./DiffPanel.tsx";
import { newId, useServerInfo, useConnectionStatus, useStore } from "./hooks.ts";
import { connection } from "./runtime.ts";
import { Timeline } from "./Timeline.tsx";

export function ThreadView({ threadId }: { readonly threadId: string }) {
  const thread = useMemo(() => createThreadStore(connection, threadId), [threadId]);
  useEffect(() => thread.start(), [thread]);
  const state = useStore(thread.store);
  const connectionStatus = useConnectionStatus();
  const capabilities = useServerInfo()?.capabilities;
  const [diffRunId, setDiffRunId] = useState<string | null>(null);
  const loadDiff = useCallback((runId: string) => thread.getTurnDiff(runId), [thread]);
  const openDiff = useCallback((runId: string) => setDiffRunId(runId), []);

  const { projection } = state;
  if (projection === null)
    return (
      <main className="thread">
        <div className="empty">{state.error ?? "同步中…"}</div>
      </main>
    );

  const activeRun: Run | undefined = projection.runs.find((run) => isActiveRunStatus(run.status));
  const queuedRuns = projection.runs.filter((run) => run.status === "queued");
  const pending = projection.runtimeRequests.filter((request) => request.status === "pending");

  const respond = (request: RuntimeRequest, optionId: string) =>
    thread.send({
      type: "runtime-request.respond",
      commandId: newId(),
      threadId,
      requestId: request.id,
      optionId,
    });

  return (
    <>
      <main className="thread">
        <header className="thread-header">
          <span>
            {projection.thread.title}
            {projection.thread.worktree !== undefined && (
              <span className="branch-tag" title={projection.thread.worktree.path}>
                {projection.thread.worktree.branch}
              </span>
            )}
          </span>
          <span className="statuses">
            <span className={`status status-${connectionStatus}`}>
              连接:
              {
                { connecting: "连接中", open: "正常", "waiting-retry": "重连中", closed: "已断开" }[
                  connectionStatus
                ]
              }
            </span>
            <span className={`status ${state.synced ? "" : "status-closed"}`}>
              同步:{state.synced ? "已同步" : "未同步"}
            </span>
          </span>
        </header>
        {capabilities?.approvals === false && (
          <div className="capability-note">
            当前 provider 不会请求审批:工具调用由它直接执行,无法在这里拒绝。
          </div>
        )}
        <Timeline
          items={projection.turnItems}
          runs={projection.runs}
          checkpoints={projection.checkpoints}
          onOpenDiff={openDiff}
        />
        {pending.map((request) => (
          <ApprovalCard key={request.id} request={request} onRespond={respond} />
        ))}
        <Composer
          activeRun={activeRun}
          queuedRuns={queuedRuns}
          onCancelQueued={(run) =>
            void thread.send({ type: "run.interrupt", commandId: newId(), threadId, runId: run.id })
          }
          unconfirmed={state.unconfirmed}
          commandError={state.commandError}
          disabled={false}
          onSend={(text) =>
            void thread.send({
              type: "message.dispatch",
              commandId: newId(),
              threadId,
              runId: newId(),
              itemId: newId(),
              text,
            })
          }
          onStop={(run) =>
            void thread.send({ type: "run.interrupt", commandId: newId(), threadId, runId: run.id })
          }
          onRetry={(commandId) => void thread.retry(commandId)}
        />
      </main>
      {diffRunId !== null && (
        <DiffPanel runId={diffRunId} load={loadDiff} onClose={() => setDiffRunId(null)} />
      )}
    </>
  );
}
