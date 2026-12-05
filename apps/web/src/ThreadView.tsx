import { createThreadStore } from "@zulv/client-runtime/threadStore";
import { isActiveRunStatus, type RuntimeRequest, type Run } from "@zulv/contracts";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { Composer } from "./Composer.tsx";
import { DeleteThread } from "./DeleteThread.tsx";
import { DiffPanel } from "./DiffPanel.tsx";
import { newId, useConnectionStatus, useScopes, useServerInfo, useStore } from "./hooks.ts";
import { connection } from "./runtime.ts";
import { Timeline } from "./Timeline.tsx";
import { SplitGroup, SplitHandle, SplitPanel } from "./ui/Resizable.tsx";

// xterm 体积较大,点开终端时才加载
const TerminalPanel = lazy(() => import("./TerminalPanel.tsx"));

export function ThreadView({
  threadId,
  onGone,
}: {
  readonly threadId: string;
  /** 线程没了(被删除,或地址里的 id 不存在):由路由决定回哪里。 */
  readonly onGone: () => void;
}) {
  const thread = useMemo(() => createThreadStore(connection, threadId), [threadId]);
  useEffect(() => thread.start(), [thread]);
  const state = useStore(thread.store);
  const connectionStatus = useConnectionStatus();
  const capabilities = useServerInfo()?.capabilities;
  const scopes = useScopes();
  const canWrite = scopes.has("write");
  const [diffRunId, setDiffRunId] = useState<string | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const loadDiff = useCallback((runId: string) => thread.getTurnDiff(runId), [thread]);
  const openDiff = useCallback((runId: string) => setDiffRunId(runId), []);

  const gone = state.deleted || state.notFound;
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);

  const { projection } = state;
  if (projection === null)
    return (
      <main className="thread">
        <div className="toolbar-spacer" />
        <div className="empty">{state.error ?? "同步中…"}</div>
      </main>
    );

  const activeRun: Run | undefined = projection.runs.find((run) => isActiveRunStatus(run.status));
  const queuedRuns = projection.runs.filter((run) => run.status === "queued");
  const deleteThread = (discardWorktree: boolean) =>
    void thread.send({ type: "thread.delete", commandId: newId(), threadId, discardWorktree });
  const showTerminal = terminalOpen && scopes.has("terminal");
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
    <SplitGroup
      id="thread"
      orientation="horizontal"
      panelIds={diffRunId === null ? ["thread"] : ["thread", "diff"]}
      className="fill"
    >
      <SplitPanel id="thread" minSize="360px">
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
            {scopes.has("terminal") && (
              <button type="button" onClick={() => setTerminalOpen((open) => !open)}>
                {terminalOpen ? "隐藏终端" : "终端"}
              </button>
            )}
            {canWrite && (
              <DeleteThread
                threadId={threadId}
                worktree={projection.thread.worktree}
                busy={activeRun !== undefined || queuedRuns.length > 0}
                onDelete={deleteThread}
              />
            )}
            <span className="statuses">
              <span className={`status status-${connectionStatus}`}>
                连接:
                {
                  {
                    connecting: "连接中",
                    open: "正常",
                    "waiting-retry": "重连中",
                    closed: "已断开",
                  }[connectionStatus]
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
          <SplitGroup
            id="thread-body"
            orientation="vertical"
            panelIds={showTerminal ? ["timeline", "terminal"] : ["timeline"]}
            className="fill"
          >
            <SplitPanel id="timeline" minSize="120px">
              <Timeline
                items={projection.turnItems}
                runs={projection.runs}
                checkpoints={projection.checkpoints}
                onOpenDiff={openDiff}
              />
            </SplitPanel>
            {showTerminal && (
              <>
                <SplitHandle orientation="vertical" />
                <SplitPanel id="terminal" defaultSize="260px" minSize="100px" maxSize="80%">
                  <Suspense fallback={<div className="empty">加载终端…</div>}>
                    <TerminalPanel threadId={threadId} />
                  </Suspense>
                </SplitPanel>
              </>
            )}
          </SplitGroup>
          <div className="dock">
            {pending.map((request) => (
              <ApprovalCard
                key={request.id}
                request={request}
                onRespond={respond}
                disabled={!canWrite}
              />
            ))}
            <Composer
              activeRun={activeRun}
              queuedRuns={queuedRuns}
              onCancelQueued={(run) =>
                void thread.send({
                  type: "run.interrupt",
                  commandId: newId(),
                  threadId,
                  runId: run.id,
                })
              }
              unconfirmed={state.unconfirmed}
              commandError={state.commandError}
              disabled={!canWrite}
              disabledReason="只读连接:没有发消息的权限"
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
                void thread.send({
                  type: "run.interrupt",
                  commandId: newId(),
                  threadId,
                  runId: run.id,
                })
              }
              onRetry={(commandId) => void thread.retry(commandId)}
            />
          </div>
        </main>
      </SplitPanel>
      {diffRunId !== null && (
        <>
          <SplitHandle orientation="horizontal" />
          <SplitPanel id="diff" defaultSize="45%" minSize="280px" maxSize="75%">
            <DiffPanel runId={diffRunId} load={loadDiff} onClose={() => setDiffRunId(null)} />
          </SplitPanel>
        </>
      )}
    </SplitGroup>
  );
}
