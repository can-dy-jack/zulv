import { createThreadStore } from "@zulv/client-runtime/threadStore";
import { isActiveRunStatus, type RuntimeRequest, type Run, type TurnDiff } from "@zulv/contracts";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Archive, ArchiveRestore } from "lucide-react";
import { useCommands } from "./commands/registry.ts";
import { agentOfThread, useAgents } from "./agents.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { Composer } from "./Composer.tsx";
import { DeleteThread } from "./DeleteThread.tsx";
import { DiffPanel } from "./DiffPanel.tsx";
import emptyStyles from "./EmptyState.module.css";
import { useTranslation } from "./i18n/index.ts";
import { newId, useConnectionStatus, useScopes, useStore } from "./hooks.ts";
import { NewThreadHero } from "./NewThreadHero.tsx";
import { ProviderModelPicker } from "./ProviderModelPicker.tsx";
import type { PickerSelection } from "./providerPicker.ts";
import { connection, shell } from "./runtime.ts";
import { ThreadHeader } from "./ThreadHeader.tsx";
import { Timeline } from "./Timeline.tsx";
import { Button } from "./ui/Button.tsx";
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
  const { t } = useTranslation();
  const thread = useMemo(() => createThreadStore(connection, threadId), [threadId]);
  useEffect(() => thread.start(), [thread]);
  const state = useStore(thread.store);
  const { projects } = useStore(shell.store).shell;
  const connectionStatus = useConnectionStatus();
  const agents = useAgents();
  const scopes = useScopes();
  const canWrite = scopes.has("write");
  const [diffPanel, setDiffPanel] = useState<{
    title: string;
    load: () => Promise<TurnDiff>;
  } | null>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const openDiff = useCallback(
    (runId: string) =>
      setDiffPanel({ title: t("diff.title"), load: () => thread.getTurnDiff(runId) }),
    [thread, t],
  );
  // 整分支 diff:worktree 从项目 HEAD 切出以来的全部改动(仅 worktree 线程有这个入口)
  const openBranchDiff = useCallback(
    () =>
      setDiffPanel({
        title: t("diff.branchTitle"),
        load: async () =>
          (await connection.request("getWorktreeDiff", { threadId })) ?? {
            patch: "",
            truncated: false,
          },
      }),
    [threadId, t],
  );

  const runningRun = state.projection?.runs.find((run) => isActiveRunStatus(run.status));
  const settled = state.projection?.thread.settledAt !== undefined;
  const settleBusy =
    state.projection?.runs.some(
      (run) => isActiveRunStatus(run.status) || run.status === "queued",
    ) ?? false;
  const toggleSettled = () =>
    void (settled ? shell.unsettleThread(threadId) : shell.settleThread(threadId)).catch(() => {});
  useCommands([
    {
      id: "toggle-settled",
      title: settled ? t("commands.unsettleThread") : t("commands.settleThread"),
      group: t("groups.thread"),
      enabled: canWrite && state.projection !== null && (settled || !settleBusy),
      run: toggleSettled,
    },
    {
      id: "toggle-terminal",
      title: t("shortcuts.toggle-terminal"),
      group: t("groups.thread"),
      enabled: scopes.has("terminal"),
      run: () => setTerminalOpen((open) => !open),
    },
    {
      id: "focus-composer",
      title: t("shortcuts.focus-composer"),
      group: t("groups.thread"),
      run: () => document.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.focus(),
    },
    {
      id: "worktree-diff",
      title: t("shortcuts.worktree-diff"),
      group: t("groups.thread"),
      enabled: state.projection?.thread.worktree !== undefined,
      run: openBranchDiff,
    },
    {
      id: "stop-run",
      title: t("commands.stopRun"),
      group: t("groups.thread"),
      enabled: canWrite && runningRun !== undefined,
      run: () =>
        void thread.send({
          type: "run.interrupt",
          commandId: newId(),
          threadId,
          runId: runningRun!.id,
        }),
    },
  ]);

  const gone = state.deleted || state.notFound;
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);

  const { projection } = state;
  if (projection === null)
    return (
      <main className="thread">
        <div className="toolbar-spacer" />
        <div className="empty">{state.error ?? t("thread.syncing")}</div>
      </main>
    );

  const activeRun: Run | undefined = projection.runs.find((run) => isActiveRunStatus(run.status));
  const queuedRuns = projection.runs.filter((run) => run.status === "queued");
  // 列表还没拿到时先不下结论
  const agent = agents === null ? undefined : agentOfThread(agents, projection.thread.agentId);
  const agentMissing = agents !== null && agent === undefined;
  const agentOff = agent?.enabled === false;
  const currentAgentId = projection.thread.agentId ?? agents?.defaultAgentId ?? null;
  const currentModelId = projection.thread.modelId ?? null;
  // 换 Provider 要等回合结束(服务端也会拒绝);同一个 Provider 里换模型随时可以,下一回合起生效
  const pickerReason = ({ agentId, modelId }: PickerSelection): string | null => {
    if (agentId !== currentAgentId)
      return activeRun === undefined ? null : t("agent.switchWhileRunning");
    return modelId === null && currentModelId !== null ? t("model.noBackToDefault") : null;
  };
  const pick = ({ agentId, modelId }: PickerSelection) => {
    if (agentId !== currentAgentId)
      void thread.send({
        type: "thread.setAgent",
        commandId: newId(),
        threadId,
        agentId,
        ...(modelId === null ? {} : { modelId }),
      });
    else if (modelId !== null)
      void thread.send({ type: "thread.setModel", commandId: newId(), threadId, modelId });
  };
  const deleteThread = (discardWorktree: boolean) =>
    void thread.send({ type: "thread.delete", commandId: newId(), threadId, discardWorktree });
  const showTerminal = terminalOpen && scopes.has("terminal");
  const pending = projection.runtimeRequests.filter((request) => request.status === "pending");
  // 还没有任何消息:显示居中的欢迎区,输入框紧跟其后(Composer 的位置不变,发出第一条消息后不会重挂载)
  const isEmpty =
    projection.turnItems.length === 0 &&
    projection.runs.length === 0 &&
    pending.length === 0 &&
    state.unconfirmed.length === 0 &&
    !showTerminal;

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
      panelIds={diffPanel === null ? ["thread"] : ["thread", "diff"]}
      className="fill"
    >
      <SplitPanel id="thread" minSize="360px">
        <main className="thread" data-empty={isEmpty ? "" : undefined}>
          <ThreadHeader
            title={projection.thread.title}
            worktree={projection.thread.worktree}
            connection={connectionStatus}
            synced={state.synced}
            terminalOpen={scopes.has("terminal") ? terminalOpen : null}
            onToggleTerminal={() => setTerminalOpen((open) => !open)}
            onOpenBranchDiff={openBranchDiff}
          >
            {canWrite && (settled || !settleBusy) && (
              <Button
                variant="ghost"
                icon
                aria-label={settled ? t("sidebar.unsettle") : t("sidebar.settle")}
                title={settled ? t("sidebar.unsettle") : t("sidebar.settle")}
                onClick={toggleSettled}
              >
                {settled ? (
                  <ArchiveRestore size={15} strokeWidth={1.75} aria-hidden />
                ) : (
                  <Archive size={15} strokeWidth={1.75} aria-hidden />
                )}
              </Button>
            )}
            {canWrite && (
              <DeleteThread
                threadId={threadId}
                worktree={projection.thread.worktree}
                busy={activeRun !== undefined || queuedRuns.length > 0}
                onDelete={deleteThread}
              />
            )}
          </ThreadHeader>
          {agent?.capabilities.approvals === false && (
            <div className="capability-note">{t("thread.approvalsOff")}</div>
          )}
          {isEmpty ? (
            <NewThreadHero
              projectId={projection.thread.projectId}
              project={projects.find((project) => project.id === projection.thread.projectId)}
              worktree={
                projection.thread.worktree === undefined
                  ? undefined
                  : { branch: projection.thread.worktree.branch }
              }
            />
          ) : (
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
                    <Suspense fallback={<div className="empty">{t("thread.loadingTerminal")}</div>}>
                      <TerminalPanel threadId={threadId} />
                    </Suspense>
                  </SplitPanel>
                </>
              )}
            </SplitGroup>
          )}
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
              disabled={!canWrite || agentMissing || agentOff}
              disabledReason={
                !canWrite
                  ? t("thread.readOnly")
                  : agentMissing
                    ? t("agent.removed")
                    : t("agent.disabledInThread")
              }
              leading={
                <ProviderModelPicker
                  agents={agents}
                  value={
                    currentAgentId === null
                      ? null
                      : { agentId: currentAgentId, modelId: currentModelId }
                  }
                  canManage={scopes.has("admin")}
                  canFavorite={canWrite}
                  disabled={!canWrite}
                  disabledReason={pickerReason}
                  onChange={pick}
                />
              }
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
          {isEmpty && <div className={emptyStyles.spacer} />}
        </main>
      </SplitPanel>
      {diffPanel !== null && (
        <>
          <SplitHandle orientation="horizontal" />
          <SplitPanel id="diff" defaultSize="45%" minSize="280px" maxSize="75%">
            <DiffPanel
              title={diffPanel.title}
              load={diffPanel.load}
              onClose={() => setDiffPanel(null)}
            />
          </SplitPanel>
        </>
      )}
    </SplitGroup>
  );
}
