import { createThreadStore } from "@zulv/client-runtime/threadStore";
import {
  DEFAULT_RUNTIME_MODE,
  isActiveRunStatus,
  isCompactRun,
  isScratchProject,
  type Command,
  type RuntimeMode,
  type RuntimeAnswer,
  type RuntimeRequest,
  type Run,
} from "@zulv/contracts";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  CircleCheck,
  ClipboardCopy,
  Copy,
  Download,
  FolderGit2,
  GitBranch,
  Hash,
  Pin,
  PinOff,
  SquareTerminal,
  Trash2,
  Undo2,
} from "lucide-react";
import { useCommands } from "../commands/registry.ts";
import { agentOfThread, useAgents } from "../agents/agents.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { QuestionCard } from "./QuestionCard.tsx";
import { Composer } from "../composer/Composer.tsx";
import { cutRunIds, promptHistory } from "../composer/promptHistory.ts";
import { threadDraftKey } from "../composer/composerDrafts.ts";
import { useDeleteThread } from "./DeleteThread.tsx";
import emptyStyles from "../new-thread/EmptyState.module.css";
import { useTranslation } from "../i18n/index.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { newId, useConnectionStatus, useScopes, useStore } from "../state/hooks.ts";
import { NewThreadHero } from "../new-thread/NewThreadHero.tsx";
import { ProviderModelPicker } from "../agents/ProviderModelPicker.tsx";
import { RuntimeModePicker } from "../agents/RuntimeModePicker.tsx";
import {
  rememberContext,
  rememberLevel,
  rememberPick,
  rememberRuntimeMode,
  updateRemembered,
} from "../agents/lastSelection.ts";
import { imagesBlocked, selectedModel } from "../agents/modelInfo.ts";
import type { PickerSelection } from "../agents/providerPicker.ts";
import { connection, shell } from "../state/runtime.ts";
import { ContextMeter } from "../composer/ContextMeter.tsx";
import { useThreadStats } from "./useThreadStats.ts";
import { parseCompactCommand } from "../composer/compactCommand.ts";
import { parsePlanCommand } from "../composer/planCommand.ts";
import { compactState, latestCompaction } from "../composer/contextUsage.ts";
import { deriveMascotActivity } from "../composer/mascot/pandaModel.ts";
import { OpenInButton } from "./OpenInButton.tsx";
import { PanelControls, ThreadActions, ThreadControls } from "./PanelControls.tsx";
import { ThreadUsageButton } from "./ThreadUsageButton.tsx";
import { useGitStatus } from "./useGitStatus.ts";
import { useThreadRightPanel } from "./useThreadRightPanel.tsx";
import { FileLinkContext, type FileTarget } from "../panels/fileLinks.ts";
import { BrowserLinkContext } from "../browser/browserLinks.ts";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { AttemptsDialog } from "./AttemptsDialog.tsx";
import { attemptsOf } from "./attempts.ts";
import { ThreadDetails } from "./ThreadDetails.tsx";
import { currentPlan, DETAILS_INSET, subagentsOf } from "./threadSummary.ts";
import { useThreadViewPrefs } from "./threadViewPrefs.ts";
import { useAgentProcesses } from "./useAgentProcesses.ts";
import { ThreadHeader } from "./ThreadHeader.tsx";
import {
  Timeline,
  type TimelineNavigation,
  type TimelinePlanAction,
  type EditedMessage,
  type TimelineRewind,
} from "./Timeline.tsx";
import { GoalBar } from "./GoalBar.tsx";
import { currentGoal } from "./runGoal.ts";
import { SelectionQuote } from "./SelectionQuote.tsx";
import { RewindBar } from "./RewindBar.tsx";
import { useRewindSession } from "./rewindSession.ts";
import { copyAttachment } from "../composer/attachments.ts";
import { errorText } from "../i18n/messages.ts";
import type { MenuItem } from "../ui/Menu.tsx";
import { saveBlob } from "../ui/saveBlob.ts";
import { reportFailure } from "../ui/reportFailure.ts";
import { projectLabel } from "../sidebar/sidebarThreads.ts";
import { exportFileName, threadToMarkdown } from "./threadMarkdown.ts";
import { FadeIn } from "../ui/Motion.tsx";
import { WorktreeSetupCard } from "./WorktreeSetupCard.tsx";
import { defaultWorktreeFor, rememberNewThreadProject } from "../new-thread/defaultTarget.ts";
import { SplitGroup, SplitHandle, SplitPanel } from "../ui/Resizable.tsx";

export function ThreadView({
  threadId,
  onGone,
  onOpenThread,
}: {
  readonly threadId: string;
  /** 线程没了(被删除,或地址里的 id 不存在):由路由决定回哪里。 */
  readonly onGone: () => void;
  /** 打开另一个线程(分支出来的新线程、分支的源线程)。 */
  readonly onOpenThread: (threadId: string) => void;
}) {
  const { t } = useTranslation();
  const thread = useMemo(() => createThreadStore(connection, threadId), [threadId]);
  useEffect(() => thread.start(), [thread]);
  const state = useStore(thread.store);
  const { projects, threads: shellThreads } = useStore(shell.store).shell;
  const [forkError, setForkError] = useState<string | null>(null);
  const connectionStatus = useConnectionStatus();
  const agents = useAgents();
  const scopes = useScopes();
  const canWrite = scopes.has("write");
  const getTurnDiff = useCallback((runId: string) => thread.getTurnDiff(runId), [thread]);
  const threadProject = projects.find(
    (project) => project.id === state.projection?.thread.projectId,
  );
  // 分支徽标和源代码管理共用:每结束一轮重读一次(agent 刚改完文件)
  const finishedRunCount = (state.projection?.runs ?? []).filter(
    (run) => run.completedAt !== null,
  ).length;
  const { status: gitStatus, refresh: refreshGitStatus } = useGitStatus(
    threadId,
    threadProject?.isGit === true,
    finishedRunCount,
  );
  // 右侧面板:终端、diff 都是里面的标签页
  const rightPanel = useThreadRightPanel({
    threadId,
    projection: state.projection,
    project: threadProject,
    canTerminal: scopes.has("terminal"),
    canWrite: scopes.has("write"),
    getTurnDiff,
    gitStatus,
    refreshGitStatus,
  });
  const panelOpen = rightPanel.state.open;
  const maximizedNow = panelOpen && rightPanel.state.maximized;
  const panelActions = useRef(rightPanel.actions);
  panelActions.current = rightPanel.actions;
  const navigate = useNavigate();
  const [renaming, setRenaming] = useState(false);
  // 并行方案:这个线程在一组里排第几,以及对比对话框
  const attempts = useMemo(() => attemptsOf(shellThreads, threadId), [shellThreads, threadId]);
  const myAttempt = attempts.find((attempt) => attempt.entry.thread.id === threadId);
  const [attemptsOpen, setAttemptsOpen] = useState(false);
  useEffect(() => setRenaming(false), [threadId]);
  // 对话内查找:focusRequest 每次 ⌘F 加一,栏已经开着时重新聚焦并全选
  const [find, setFind] = useState({ open: false, focusRequest: 0 });
  const openFind = () => {
    if (maximizedNow) rightPanel.actions.setMaximized(false);
    setFind((current) => ({ open: true, focusRequest: current.focusRequest + 1 }));
  };
  const closeFind = useCallback(() => setFind((current) => ({ ...current, open: false })), []);
  // 兜底自动压缩的阈值是服务端设置,只有 admin 读得到;读不到就在用量浮层里含糊地说
  const canAdmin = scopes.has("admin");
  const [autoCompactPercent, setAutoCompactPercent] = useState<number | null>(null);
  useEffect(() => {
    if (!canAdmin) return;
    let live = true;
    connection.request("getServerSettings").then(
      (settings) => live && setAutoCompactPercent(settings.autoCompactPercent),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [canAdmin]);
  // 对话里的文件链接(回复里的路径、工具行、@ 引用)在右侧面板的文件标签页里打开;只读连接读不了文件,不给
  const openFile = useCallback((target: FileTarget) => panelActions.current.openFile(target), []);
  const threadCwd = state.projection?.thread.cwd;
  const fileLinks = useMemo(
    () => (canWrite && threadCwd !== undefined ? { cwd: threadCwd, open: openFile } : null),
    [canWrite, threadCwd, openFile],
  );
  // 对话和终端里的本机链接在内置浏览器里打开(只有桌面版有)
  const openBrowser = useCallback((url: string) => panelActions.current.openBrowser(url), []);
  const browserAvailable = rightPanel.browserUnavailable === null;
  const browserLinks = useMemo(
    () => (browserAvailable ? { open: openBrowser } : null),
    [browserAvailable, openBrowser],
  );
  const openDiff = useCallback(
    (runId: string) => panelActions.current.openDiff({ kind: "turn", runId }),
    [],
  );
  // 整分支 diff:worktree 从项目 HEAD 切出以来的全部改动(仅 worktree 线程有这个入口)
  const openBranchDiff = useCallback(() => panelActions.current.openDiff({ kind: "branch" }), []);
  const openLatestDiff = useCallback(() => panelActions.current.openDiff({ kind: "latest" }), []);
  const openGit = useCallback(() => panelActions.current.openGit(), []);

  const runningRun = state.projection?.runs.find((run) => isActiveRunStatus(run.status));
  // 追踪刚结束的这一轮结果,让熊猫在回合完成/失败瞬间短暂欢呼或流汗(打开历史对话不重放)
  const [recentOutcome, setRecentOutcome] = useState<"completed" | "failed" | null>(null);
  const prevRunningRunId = useRef<string | null>(null);
  useEffect(() => {
    prevRunningRunId.current = null;
    setRecentOutcome(null);
  }, [threadId]);
  useEffect(() => {
    const activeId = runningRun?.id ?? null;
    const previousId = prevRunningRunId.current;
    prevRunningRunId.current = activeId;
    if (activeId !== null) {
      setRecentOutcome(null);
      return;
    }
    if (previousId === null) return;
    const finished = state.projection?.runs.find((run) => run.id === previousId);
    if (finished === undefined || isCompactRun(finished)) return;
    if (finished.status !== "completed" && finished.status !== "failed") return;
    const outcome = finished.status;
    setRecentOutcome(outcome);
    const timer = setTimeout(
      () => setRecentOutcome((current) => (current === outcome ? null : current)),
      outcome === "completed" ? 2800 : 3500,
    );
    return () => clearTimeout(timer);
  }, [runningRun?.id, state.projection?.runs]);
  const settled = state.projection?.thread.settledAt !== undefined;
  const settleBusy =
    state.projection?.runs.some(
      (run) => isActiveRunStatus(run.status) || run.status === "queued",
    ) ?? false;
  const toggleSettled = () =>
    reportFailure(
      settled ? shell.unsettleThread(threadId) : shell.settleThread(threadId),
      `settle:${threadId}`,
      t(settled ? "toast.unsettleFailed" : "toast.settleFailed"),
    );
  const pinned = state.projection?.thread.pinnedAt !== undefined;
  const togglePinned = () =>
    reportFailure(
      pinned ? shell.unpinThread(threadId) : shell.pinThread(threadId),
      `pin:${threadId}`,
      t(pinned ? "toast.unpinFailed" : "toast.pinFailed"),
    );
  const deletion = useDeleteThread({
    onDelete: (target, discardWorktree) =>
      void thread.send({
        type: "thread.delete",
        commandId: newId(),
        threadId: target.threadId,
        discardWorktree,
      }),
  });
  // 还没有任何 run 就没有可起标题的内容;已经在生成就不必再点
  const generatingTitle = state.projection?.thread.titleRegeneration !== undefined;
  const canRegenerateTitle =
    canWrite && (state.projection?.runs.length ?? 0) > 0 && !generatingTitle;
  const compaction = compactState(state.projection?.runs ?? []);
  const compact = (instructions = "") =>
    void thread.send({
      type: "thread.compact",
      commandId: newId(),
      threadId,
      runId: newId(),
      itemId: newId(),
      ...(instructions === "" ? {} : { instructions }),
    });
  const regenerateTitle = () =>
    void thread.send({ type: "thread.regenerateTitle", commandId: newId(), threadId });
  const renameThread = (title: string) => {
    setRenaming(false);
    void thread.send({ type: "thread.rename", commandId: newId(), threadId, title });
  };
  // 回退和分支(编辑消息、重新生成、重试、分支到新对话)
  const projectionRef = useRef(state.projection);
  projectionRef.current = state.projection;
  // 正在"回退并重写"的那条用户消息:它放在底部输入框里,发送时才真正回退
  const [rewinding, setRewinding, beginRewind] = useRewindSession(threadId);
  const rewindRun = useCallback(
    (runId: string, input: { readonly message?: EditedMessage; readonly restoreFiles: boolean }) =>
      void thread.send({
        type: "thread.rewind",
        commandId: newId(),
        threadId,
        fromRunId: runId,
        runId: newId(),
        itemId: newId(),
        ...(input.message === undefined
          ? {}
          : { text: input.message.text, attachments: [...input.message.attachments] }),
        ...(input.restoreFiles ? { restoreFiles: true } : {}),
      }),
    [thread, threadId],
  );
  const forkThread = useCallback(
    async (
      point: { readonly through: string } | { readonly before: string },
      message?: EditedMessage,
    ) => {
      const projection = projectionRef.current;
      if (projection === null) return;
      setForkError(null);
      // "之前":这一轮之前最近的一个(没被取消的)回合;第一轮之前就是不带历史
      let throughRunId: string | null;
      if ("through" in point) throughRunId = point.through;
      else {
        const target = projection.runs.find((run) => run.id === point.before);
        throughRunId =
          projection.runs
            .filter(
              (run) =>
                target !== undefined && run.ordinal < target.ordinal && run.status !== "cancelled",
            )
            .sort((a, b) => b.ordinal - a.ordinal)[0]?.id ?? null;
      }
      const forkId = newId();
      try {
        await connection.request("dispatchCommand", {
          type: "thread.fork",
          commandId: newId(),
          threadId: forkId,
          sourceThreadId: threadId,
          throughRunId,
          title: projection.thread.title,
        });
        if (message !== undefined) {
          // 附件只能属于一个线程:编辑后的消息带着原来的附件时,给新线程各复制一份
          const attachments = await Promise.all(message.attachments.map(copyAttachment));
          const send: Command = {
            type: "message.dispatch",
            commandId: newId(),
            threadId: forkId,
            runId: newId(),
            itemId: newId(),
            text: message.text,
            ...(attachments.length === 0 ? {} : { attachments }),
          };
          await connection.request("dispatchCommand", send);
        }
        onOpenThread(forkId);
      } catch (reason) {
        setForkError(t("rewind.forkFailed", { detail: errorText(reason) }));
      }
    },
    [threadId, onOpenThread, t],
  );
  const { formatDateTime } = useDateTimeFormat();
  // 导出为 Markdown:命令面板和菜单共用;没有可导出的内容时返回 null。长对话还有没加载的早期回合时先全部加载
  const buildMarkdown = useCallback(async (): Promise<{
    text: string;
    fileName: string;
  } | null> => {
    if (thread.store.getState().olderRuns.length > 0) await thread.loadAllHistory();
    const current = thread.store.getState().projection;
    if (current === null) return null;
    const project = projects.find((entry) => entry.id === current.thread.projectId);
    const projectName =
      project !== undefined
        ? projectLabel(project, t("sidebar.noProject"))
        : isScratchProject({ id: current.thread.projectId })
          ? t("sidebar.noProject")
          : "";
    const time = formatDateTime(new Date());
    const text = threadToMarkdown({
      title: current.thread.title,
      subtitle: projectName === "" ? time : t("thread.export.meta", { project: projectName, time }),
      runs: current.runs,
      items: current.turnItems,
      labels: {
        user: t("thread.export.user"),
        assistant: t("thread.export.assistant"),
        interrupted: t("thread.export.interrupted"),
        failed: t("thread.export.failed"),
        attachment: (name, image) =>
          t(image ? "thread.export.attachment" : "thread.export.file", { name }),
      },
    });
    return text === null
      ? null
      : {
          text,
          fileName: exportFileName(current.thread.title, t("thread.export.fallbackName")),
        };
  }, [thread, projects, t, formatDateTime]);
  const copyMarkdown = () => {
    const built = buildMarkdown();
    // 要先加载历史时内容是异步的:交给 ClipboardItem 一个 Promise,Safari 才认这次点击的用户激活
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write !== undefined) {
      const blob = built.then((result) => {
        if (result === null) throw new Error("Nothing to export.");
        return new Blob([result.text], { type: "text/plain" });
      });
      void navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]).catch(() => {});
    } else
      void built.then((result) => {
        if (result !== null) void navigator.clipboard?.writeText(result.text);
      });
  };
  const saveMarkdown = () => {
    void buildMarkdown().then((built) => {
      if (built !== null)
        saveBlob(new Blob([built.text], { type: "text/markdown;charset=utf-8" }), built.fileName);
    });
  };
  const exportable =
    state.olderRuns.length > 0 ||
    (state.projection?.turnItems.some(
      (entry) =>
        (entry.type === "user_message" || entry.type === "assistant_message") &&
        (entry.text.trim() !== "" || (entry.attachments?.length ?? 0) > 0),
    ) ??
      false);
  // 计划模式:Provider 确定没有时不能开(已经开着的仍能关)
  const planOn = state.projection?.thread.planMode === true;
  const planAgentId = state.projection?.thread.agentId ?? agents?.defaultAgentId ?? null;
  const planUnsupported =
    agents?.agents.find((entry) => entry.id === planAgentId)?.capabilities.planMode === "none";
  const setPlanMode = useCallback(
    (planMode: boolean) =>
      void thread.send({ type: "thread.setPlanMode", commandId: newId(), threadId, planMode }),
    [thread, threadId],
  );
  const lastReplyRun = state.projection?.runs
    .filter((run) => run.status === "completed" && !isCompactRun(run))
    .sort((a, b) => b.ordinal - a.ordinal)[0];

  const { projection } = state;
  const pending =
    projection === null
      ? []
      : projection.runtimeRequests.filter((request) => request.status === "pending");
  // 还没有任何消息:显示居中的欢迎区,输入框紧跟其后(Composer 的位置不变,发出第一条消息后不会重挂载)
  const isEmpty =
    projection !== null &&
    projection.turnItems.length === 0 &&
    projection.runs.length === 0 &&
    pending.length === 0 &&
    state.unconfirmed.length === 0;
  const hasFloatingDock = projection !== null && !isEmpty;
  // 时间线在(不是空线程的欢迎区):对话内查找才有东西可找
  const hasTimeline = hasFloatingDock;

  useCommands([
    {
      id: "rename-thread",
      title: t("commands.renameThread"),
      group: t("groups.thread"),
      enabled: canWrite && state.projection !== null,
      run: () => setRenaming(true),
    },
    {
      id: "regenerate-title",
      title: t("commands.regenerateTitle"),
      group: t("groups.thread"),
      enabled: canRegenerateTitle,
      run: regenerateTitle,
    },
    {
      id: "toggle-settled",
      title: settled ? t("commands.unsettleThread") : t("commands.settleThread"),
      group: t("groups.thread"),
      enabled: canWrite && state.projection !== null && (settled || !settleBusy),
      run: toggleSettled,
    },
    {
      id: "toggle-pinned",
      title: pinned ? t("commands.unpinThread") : t("commands.pinThread"),
      group: t("groups.thread"),
      enabled: canWrite && state.projection !== null,
      run: togglePinned,
    },
    {
      id: "toggle-terminal",
      title: t("shortcuts.toggle-terminal"),
      group: t("groups.thread"),
      enabled: scopes.has("terminal"),
      run: rightPanel.actions.toggleTerminal,
    },
    {
      id: "new-terminal",
      title: t("terminal.new"),
      group: t("groups.thread"),
      enabled: scopes.has("terminal"),
      run: rightPanel.actions.newTerminal,
    },
    {
      id: "toggle-right-panel",
      title: t("shortcuts.toggle-right-panel"),
      group: t("groups.thread"),
      run: rightPanel.actions.toggle,
    },
    {
      id: "new-browser-tab",
      title: t("browser.newTabCommand"),
      group: t("groups.thread"),
      enabled: browserAvailable,
      keywords: ["browser", "web", "浏览器", "瀏覽器"],
      run: () => rightPanel.actions.openBrowser(),
    },
    {
      id: "find-in-thread",
      title: t("shortcuts.find-in-thread"),
      group: t("groups.thread"),
      enabled: hasTimeline,
      run: openFind,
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
      id: "copy-thread-markdown",
      title: t("commands.copyThreadMarkdown"),
      group: t("groups.thread"),
      enabled: exportable,
      run: copyMarkdown,
    },
    {
      id: "save-thread-markdown",
      title: t("commands.saveThreadMarkdown"),
      group: t("groups.thread"),
      enabled: exportable,
      run: saveMarkdown,
    },
    {
      id: "compact-context",
      title: t("commands.compactContext"),
      group: t("groups.thread"),
      enabled: canWrite && (compaction === "ready" || compaction === "queue"),
      run: () => compact(),
    },
    {
      id: "toggle-plan-mode",
      title: planOn ? t("commands.exitPlanMode") : t("commands.enterPlanMode"),
      group: t("groups.thread"),
      enabled: canWrite && state.projection !== null && (planOn || !planUnsupported),
      run: () => setPlanMode(!planOn),
    },
    {
      id: "regenerate-reply",
      title: t("commands.regenerateReply"),
      group: t("groups.thread"),
      enabled: canWrite && !settleBusy && lastReplyRun !== undefined,
      run: () => lastReplyRun !== undefined && rewindRun(lastReplyRun.id, { restoreFiles: false }),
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

  const threadBodyRef = useRef<HTMLDivElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const timelineNavigation = useRef<TimelineNavigation | null>(null);
  const jumpToRun = useCallback(
    (runId: string) => timelineNavigation.current?.jumpToRun(runId),
    [],
  );

  // 对话详情卡片:agent 启动的进程定时刷新,同一节拍刷新终端在跑什么
  const viewPrefs = useThreadViewPrefs();
  const detailsOn = viewPrefs.details && hasTimeline;
  const [detailsPushed, setDetailsPushed] = useState(false);
  const agentProcesses = useAgentProcesses({
    threadId,
    enabled: detailsOn,
    refreshKey: finishedRunCount,
    onTick: rightPanel.actions.refreshTerminals,
  });
  // 上下文与用量:输入框的圆环摘要和对话详情共用一份
  const threadStats = useThreadStats({
    threadId,
    enabled: hasTimeline,
    refreshKey: `${finishedRunCount}:${state.projection?.thread.context?.updatedAt ?? ""}`,
  });
  const turnItems = state.projection?.turnItems;
  const projectionRuns = state.projection?.runs;
  const details = useMemo(
    () =>
      turnItems === undefined || projectionRuns === undefined
        ? null
        : { plan: currentPlan(turnItems, projectionRuns), subagents: subagentsOf(turnItems) },
    [turnItems, projectionRuns],
  );

  // 输入区浮在时间线底部:把它的实时高度同步到 CSS 变量,供时间线底部留白和"回到底部"按钮避让
  useLayoutEffect(() => {
    const body = threadBodyRef.current;
    const dock = dockRef.current;
    if (!hasFloatingDock || body === null || dock === null) {
      body?.style.removeProperty("--dock-height");
      return;
    }
    const sync = () => {
      body.style.setProperty(
        "--dock-height",
        `${Math.ceil(dock.getBoundingClientRect().height)}px`,
      );
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(dock, { box: "border-box" });
    return () => {
      observer.disconnect();
      body.style.removeProperty("--dock-height");
    };
  }, [hasFloatingDock]);

  // 回退入口:内容只随"能不能回退"变化(流式输出时不让每条消息都跟着重渲染);轮次数从最新的投影里算
  const threadAgent =
    agents === null || projection === null
      ? undefined
      : agentOfThread(agents, projection.thread.agentId);
  const rewindBlocked = !canWrite
    ? t("thread.readOnly")
    : agents !== null && threadAgent === undefined
      ? t("agent.removed")
      : threadAgent?.enabled === false
        ? t("agent.disabledInThread")
        : settleBusy
          ? t("rewind.busy")
          : null;
  // 记着的回退状态可能过时了:现在不能回退,或那一轮已经不在了。连上、读到对话之前不下结论
  const rewindStale =
    rewinding !== null &&
    canWrite &&
    projection !== null &&
    (rewindBlocked !== null || !projection.runs.some((run) => run.id === rewinding.runId));
  useEffect(() => {
    if (rewindStale) setRewinding(null);
  }, [rewindStale, setRewinding]);
  const rewind = useMemo<TimelineRewind | null>(
    () =>
      canWrite
        ? {
            blocked: rewindBlocked,
            laterTurns: (runId) => {
              const runs = projectionRef.current?.runs ?? [];
              const target = runs.find((run) => run.id === runId);
              return target === undefined
                ? 0
                : runs.filter(
                    (run) =>
                      run.ordinal > target.ordinal &&
                      run.status !== "cancelled" &&
                      !isCompactRun(run),
                  ).length;
            },
            preview: (runId) =>
              connection
                .request("previewRewind", { threadId, fromRunId: runId })
                .then((result) => result.preview),
            beginEdit: (item) =>
              beginRewind(newId(), {
                runId: item.runId,
                text: item.text,
                attachments: item.attachments ?? [],
              }),
            rewind: rewindRun,
            fork: (point, message) => void forkThread(point, message),
          }
        : null,
    [canWrite, rewindBlocked, threadId, rewindRun, forkThread],
  );
  // "按计划实施":计划模式开着、最近一轮(不算取消的)是正常结束的回复回合、没有回合在跑或排队
  const latestRun = projection?.runs
    .filter((run) => run.status !== "cancelled")
    .reduce<Run | undefined>(
      (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
      undefined,
    );
  const implementRunId =
    canWrite &&
    planOn &&
    !settleBusy &&
    latestRun?.status === "completed" &&
    !isCompactRun(latestRun) &&
    rewindBlocked === null
      ? latestRun.id
      : null;
  const implementMessage = t("plan.implementMessage");
  const planAction = useMemo<TimelinePlanAction | null>(
    () =>
      implementRunId === null
        ? null
        : {
            runId: implementRunId,
            implement: () => {
              setPlanMode(false);
              void thread.send({
                type: "message.dispatch",
                commandId: newId(),
                threadId,
                runId: newId(),
                itemId: newId(),
                text: implementMessage,
              });
            },
          },
    [implementRunId, implementMessage, setPlanMode, thread, threadId],
  );
  // 源线程还在就能点过去;引用保持稳定,时间线的 ActionsContext 才不会跟着每个事件变
  const forkSourceThreadId = state.projection?.thread.forkedFrom?.threadId;
  const forkSourceExists =
    forkSourceThreadId !== undefined &&
    shellThreads.some((entry) => entry.thread.id === forkSourceThreadId);
  const openForkSource = useMemo(
    () =>
      forkSourceExists && forkSourceThreadId !== undefined
        ? () => onOpenThread(forkSourceThreadId)
        : null,
    [forkSourceExists, forkSourceThreadId, onOpenThread],
  );

  if (projection === null)
    return (
      <main className="thread">
        <div className="toolbar-spacer" />
        <div className="empty">{state.error ?? t("thread.syncing")}</div>
      </main>
    );

  const activeRun: Run | undefined = projection.runs.find((run) => isActiveRunStatus(run.status));
  const queuedRuns = projection.runs.filter((run) => run.status === "queued");
  const mascotActivity = deriveMascotActivity({
    pendingCount: pending.length + (activeRun?.status === "waiting" ? 1 : 0),
    activeRun: activeRun !== undefined,
    runningTool:
      activeRun !== undefined &&
      projection.turnItems.some(
        (item) =>
          item.runId === activeRun.id &&
          item.status === "running" &&
          (item.type === "tool_call" || item.type === "assistant_message"),
      ),
    commandError: (state.commandError ?? forkError) !== null,
    recentOutcome,
  });
  // 列表还没拿到时先不下结论
  const agent = agents === null ? undefined : agentOfThread(agents, projection.thread.agentId);
  const agentMissing = agents !== null && agent === undefined;
  const agentOff = agent?.enabled === false;
  const currentAgentId = projection.thread.agentId ?? agents?.defaultAgentId ?? null;
  const currentModelId = projection.thread.modelId ?? null;
  const currentLevel = projection.thread.thinkingLevel ?? null;
  const currentContextWindow = projection.thread.contextWindow ?? null;
  const currentUltracode = projection.thread.ultracode === true;
  const currentSpeed = projection.thread.speed ?? null;
  const currentRuntimeMode = projection.thread.runtimeMode ?? DEFAULT_RUNTIME_MODE;
  const approvals =
    agents?.agents.find((agent) => agent.id === currentAgentId)?.capabilities.approvals !== false;
  const smartApprove =
    agents?.agents.find((agent) => agent.id === currentAgentId)?.capabilities.smartApprove === true;
  const pickRuntimeMode = (runtimeMode: RuntimeMode) => {
    updateRemembered((remembered) => rememberRuntimeMode(remembered, runtimeMode));
    void thread.send({ type: "thread.setRuntimeMode", commandId: newId(), threadId, runtimeMode });
  };
  const pickerValue =
    currentAgentId === null ? null : { agentId: currentAgentId, modelId: currentModelId };
  const contextWindowSize =
    currentContextWindow ?? selectedModel(agents, pickerValue)?.capabilities?.contextWindow ?? null;
  // 换 Provider 和换模型一样:有回合在跑也能换,从下一条消息起生效
  const pickerReason = ({ agentId, modelId }: PickerSelection): string | null =>
    agentId === currentAgentId && modelId === null && currentModelId !== null
      ? t("model.noBackToDefault")
      : null;
  const pick = ({ agentId, modelId }: PickerSelection) => {
    // 新对话默认沿用最近一次的选择,不管是在新对话页还是在这里改的
    updateRemembered((remembered) => rememberPick(remembered, { agentId, modelId }));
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
  const forkedFrom = projection.thread.forkedFrom;
  const goal = currentGoal(projection.runs, currentAgentId);

  // 标题菜单里的线程操作:收纳、复制、删除
  const busy = activeRun !== undefined || queuedRuns.length > 0;
  const worktree = projection.thread.worktree;
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  const newThreadInWorktree = () => {
    if (worktree === undefined) return;
    rememberNewThreadProject(projection.thread.projectId);
    void navigate({
      to: "/new",
      search: { project: projection.thread.projectId, worktree: true, reuse: worktree.path },
    });
  };
  const threadMenuItems: MenuItem[] = [
    {
      label: pinned ? t("thread.header.unpin") : t("thread.header.pin"),
      icon: pinned ? (
        <PinOff size={14} strokeWidth={1.75} aria-hidden />
      ) : (
        <Pin size={14} strokeWidth={1.75} aria-hidden />
      ),
      separatorBefore: true,
      onSelect: togglePinned,
    },
    {
      label: settled ? t("thread.header.unsettle") : t("thread.header.settle"),
      icon: settled ? (
        <Undo2 size={14} strokeWidth={1.75} aria-hidden />
      ) : (
        <CircleCheck size={14} strokeWidth={1.75} aria-hidden />
      ),
      disabled: !settled && settleBusy,
      ...(!settled && settleBusy ? { hint: t("thread.header.settleBusy") } : {}),
      onSelect: toggleSettled,
    },
    // 接着在 agent 自己的终端界面里聊:要能开终端,agent 也要支持
    ...(agent?.capabilities.terminalResume === true && scopes.has("terminal")
      ? [
          {
            label: t("thread.header.continueInTerminal"),
            icon: <SquareTerminal size={14} strokeWidth={1.75} aria-hidden />,
            disabled: settleBusy || projection.runs.length === 0,
            ...(settleBusy ? { hint: t("thread.header.continueInTerminalBusy") } : {}),
            onSelect: () =>
              reportFailure(
                rightPanel.actions.continueInTerminal(),
                `terminal-resume:${threadId}`,
                t("toast.continueInTerminalFailed"),
              ),
          },
        ]
      : []),
    {
      label: t("thread.header.copyMarkdown"),
      icon: <ClipboardCopy size={14} strokeWidth={1.75} aria-hidden />,
      separatorBefore: true,
      disabled: !exportable,
      onSelect: copyMarkdown,
    },
    {
      label: t("thread.header.saveMarkdown"),
      icon: <Download size={14} strokeWidth={1.75} aria-hidden />,
      disabled: !exportable,
      onSelect: saveMarkdown,
    },
    {
      label: t("thread.header.copyWorkspacePath"),
      icon: <Copy size={14} strokeWidth={1.75} aria-hidden />,
      separatorBefore: true,
      onSelect: () => copy(worktree?.path ?? projection.thread.cwd),
    },
    ...(worktree === undefined
      ? []
      : [
          {
            label: t("thread.header.copyBranch"),
            icon: <GitBranch size={14} strokeWidth={1.75} aria-hidden />,
            onSelect: () => copy(worktree.branch),
          },
          ...(canWrite
            ? [
                {
                  label: t("thread.header.newThreadInWorktree"),
                  icon: <FolderGit2 size={14} strokeWidth={1.75} aria-hidden />,
                  onSelect: newThreadInWorktree,
                },
              ]
            : []),
        ]),
    {
      label: t("thread.header.copyThreadId"),
      icon: <Hash size={14} strokeWidth={1.75} aria-hidden />,
      onSelect: () => copy(threadId),
    },
    {
      label: t("deleteThread.label"),
      icon: <Trash2 size={14} strokeWidth={1.75} aria-hidden />,
      danger: true,
      disabled: busy || deletion.loading !== null,
      ...(busy ? { hint: t("deleteThread.busy") } : {}),
      separatorBefore: true,
      onSelect: () => deletion.begin({ threadId, worktree }),
    },
  ];
  const projectId = projection.thread.projectId;
  const newThreadInProject = () => {
    rememberNewThreadProject(projectId);
    void navigate({
      to: "/new",
      search: { project: projectId, worktree: defaultWorktreeFor(threadProject) },
    });
  };

  const respond = (
    request: RuntimeRequest,
    optionId: string,
    answers?: ReadonlyArray<RuntimeAnswer>,
  ) =>
    thread.send({
      type: "runtime-request.respond",
      commandId: newId(),
      threadId,
      requestId: request.id,
      optionId,
      ...(answers === undefined ? {} : { answers }),
    });

  // 和右侧面板分栏时,对话的操作在对话区自己的右上角;面板关着或最大化时和面板开关并排
  const split = panelOpen && !maximizedNow;
  const threadActions = (
    <ThreadActions
      usage={
        <ThreadUsageButton
          agentId={currentAgentId}
          autoFetch={hasTimeline}
          settledRuns={projection.runs.filter((run) => !isActiveRunStatus(run.status)).length}
        />
      }
      openIn={canWrite ? <OpenInButton threadId={threadId} /> : undefined}
      find={
        hasTimeline && !maximizedNow
          ? { open: find.open, onToggle: find.open ? closeFind : openFind }
          : undefined
      }
    />
  );

  return (
    <FileLinkContext.Provider value={fileLinks}>
      <BrowserLinkContext.Provider value={browserLinks}>
        <div className="thread-workspace fill" data-maximized={maximizedNow || undefined}>
          <PanelControls
            panelOpen={panelOpen}
            onTogglePanel={rightPanel.actions.toggle}
            threadActions={split ? undefined : threadActions}
            maximize={
              panelOpen
                ? {
                    maximized: maximizedNow,
                    onToggle: () => rightPanel.actions.setMaximized(!maximizedNow),
                  }
                : null
            }
          />
          <SplitGroup
            id="thread"
            orientation="horizontal"
            panelIds={["thread", ...(panelOpen ? ["panel"] : [])]}
            className="fill"
          >
            <SplitPanel id="thread" minSize="360px" away={maximizedNow}>
              <main className="thread" data-empty={isEmpty ? "" : undefined} inert={maximizedNow}>
                {split && <ThreadControls>{threadActions}</ThreadControls>}
                <ThreadHeader
                  title={projection.thread.title}
                  projectId={projection.thread.projectId}
                  project={projects.find((project) => project.id === projection.thread.projectId)}
                  generating={projection.thread.titleRegeneration !== undefined}
                  titleError={projection.thread.titleError}
                  titleActions={
                    canWrite
                      ? {
                          renaming,
                          onStartRename: () => setRenaming(true),
                          onCancelRename: () => setRenaming(false),
                          onRename: renameThread,
                          onRegenerate: canRegenerateTitle ? regenerateTitle : undefined,
                          items: threadMenuItems,
                        }
                      : null
                  }
                  worktree={projection.thread.worktree}
                  gitStatus={gitStatus}
                  connection={connectionStatus}
                  synced={state.synced}
                  onOpenBranchDiff={openBranchDiff}
                  onOpenChanges={openLatestDiff}
                  onOpenGit={gitStatus !== null ? openGit : undefined}
                  attempt={
                    myAttempt === undefined
                      ? null
                      : { index: myAttempt.index, count: attempts.length }
                  }
                  onOpenAttempts={() => setAttemptsOpen(true)}
                  onNewThreadInProject={canWrite ? newThreadInProject : undefined}
                  showBranch={!detailsOn}
                  reserveControls
                />
                {deletion.error !== null && <div className="form-error">{deletion.error}</div>}
                {deletion.dialog}
                <AttemptsDialog
                  open={attemptsOpen}
                  onOpenChange={setAttemptsOpen}
                  threads={shellThreads}
                  currentThreadId={threadId}
                  onOpenThread={onOpenThread}
                />
                <div
                  className="thread-body"
                  ref={threadBodyRef}
                  data-details-push={detailsPushed || undefined}
                  style={
                    detailsPushed
                      ? ({ "--details-inset": `${DETAILS_INSET}px` } as CSSProperties)
                      : undefined
                  }
                >
                  {isEmpty ? (
                    <NewThreadHero
                      projectId={projection.thread.projectId}
                      project={projects.find(
                        (project) => project.id === projection.thread.projectId,
                      )}
                      worktree={
                        projection.thread.worktree === undefined
                          ? undefined
                          : { branch: projection.thread.worktree.branch }
                      }
                    />
                  ) : (
                    <ErrorBoundary
                      resetKeys={[threadId]}
                      fallback={({ error, componentStack, reset }) => (
                        <PanelCrash error={error} componentStack={componentStack} onRetry={reset} />
                      )}
                    >
                      <Timeline
                        items={projection.turnItems}
                        runs={projection.runs}
                        checkpoints={projection.checkpoints}
                        agentId={currentAgentId}
                        onOpenDiff={openDiff}
                        forkedFrom={forkedFrom}
                        onOpenForkSource={openForkSource}
                        rewind={rewind}
                        find={{ ...find, onClose: closeFind }}
                        olderRuns={state.olderRuns}
                        loadRuns={thread.loadRuns}
                        search={thread.search}
                        planAction={planAction}
                        navigationRef={timelineNavigation}
                        {...(threadStats.stats === null
                          ? {}
                          : { creditsByRun: threadStats.stats.credits.byRun })}
                      />
                    </ErrorBoundary>
                  )}
                  {detailsOn && details !== null && (
                    <ErrorBoundary
                      resetKeys={[threadId]}
                      fallback={({ error, componentStack, reset }) => (
                        <PanelCrash error={error} componentStack={componentStack} onRetry={reset} />
                      )}
                    >
                      <ThreadDetails
                        findOpen={find.open}
                        git={
                          threadProject?.isGit === true
                            ? {
                                status: gitStatus,
                                worktree,
                                onOpenGit: gitStatus !== null ? openGit : undefined,
                                onOpenChanges: openLatestDiff,
                                onOpenBranchDiff: openBranchDiff,
                              }
                            : null
                        }
                        plan={details.plan}
                        planMode={planOn}
                        running={activeRun !== undefined}
                        subagents={details.subagents}
                        onJumpToRun={jumpToRun}
                        terminals={rightPanel.terminals}
                        browsers={rightPanel.browsers}
                        services={rightPanel.services}
                        processes={agentProcesses.processes}
                        onFocusSurface={rightPanel.actions.focusSurface}
                        onOpenService={rightPanel.actions.openBrowser}
                        onStopProcess={canWrite ? agentProcesses.stop : undefined}
                        onPushedChange={setDetailsPushed}
                        usage={{
                          stats: threadStats.stats,
                          context: projection.thread.context,
                          windowSize: contextWindowSize,
                          running: activeRun !== undefined,
                          onInspect: threadStats.inspect,
                          inspecting: threadStats.inspecting,
                        }}
                      />
                    </ErrorBoundary>
                  )}
                  <div className="dock" ref={dockRef}>
                    {worktree !== undefined && (
                      <WorktreeSetupCard
                        key={threadId}
                        threadId={threadId}
                        busy={busy}
                        canWrite={canWrite}
                      />
                    )}
                    {pending.map((request, index) => (
                      <FadeIn key={request.id} from="up">
                        {request.questions === undefined ? (
                          <ApprovalCard
                            request={request}
                            onRespond={respond}
                            disabled={!canWrite}
                            autoFocus={index === 0}
                            runtimeMode={currentRuntimeMode}
                          />
                        ) : (
                          <QuestionCard
                            request={request}
                            onRespond={respond}
                            disabled={!canWrite}
                            autoFocus={index === 0}
                          />
                        )}
                      </FadeIn>
                    ))}
                    {goal !== null && (
                      <GoalBar
                        goal={goal}
                        disabled={!canWrite || agentMissing || agentOff}
                        busy={busy}
                        onPause={() =>
                          void thread.send({
                            type: "run.interrupt",
                            commandId: newId(),
                            threadId,
                            runId: goal.runId,
                          })
                        }
                        onResume={() =>
                          void thread.send({
                            type: "message.dispatch",
                            commandId: newId(),
                            threadId,
                            runId: newId(),
                            itemId: newId(),
                            text: goal.resume,
                          })
                        }
                        onCancel={() =>
                          void thread.send({
                            type: "run.dropGoal",
                            commandId: newId(),
                            threadId,
                            runId: goal.runId,
                          })
                        }
                      />
                    )}
                    {canWrite && !agentMissing && !agentOff && <SelectionQuote />}
                    <Composer
                      draftKey={threadDraftKey(threadId)}
                      activeRun={activeRun}
                      mascot={{ activity: mascotActivity, ducked: pending.length > 0 }}
                      suggestion={
                        activeRun === undefined && queuedRuns.length === 0
                          ? projection.thread.promptSuggestion
                          : undefined
                      }
                      history={() => {
                        // 太长的早期消息先在后台加载,翻到那里时就能召回
                        const cut = cutRunIds(state.olderRuns);
                        if (cut.length > 0) void thread.loadRuns(cut.slice(-10)).catch(() => {});
                        return promptHistory(state.olderRuns, projection.turnItems, queuedRuns);
                      }}
                      queuedRuns={queuedRuns}
                      onCancelQueued={(run) =>
                        void thread.send({
                          type: "run.interrupt",
                          commandId: newId(),
                          threadId,
                          runId: run.id,
                        })
                      }
                      onSteerQueued={(run) =>
                        void thread.send({
                          type: "run.steer",
                          commandId: newId(),
                          threadId,
                          runId: run.id,
                        })
                      }
                      onEditQueued={(run, edited) =>
                        void thread.send({
                          type: "run.editQueued",
                          commandId: newId(),
                          threadId,
                          runId: run.id,
                          text: edited.text,
                          attachments: [...edited.attachments],
                        })
                      }
                      unconfirmed={state.unconfirmed}
                      commandError={state.commandError ?? forkError}
                      disabled={!canWrite || agentMissing || agentOff}
                      disabledReason={
                        !canWrite
                          ? t("thread.readOnly")
                          : agentMissing
                            ? t("agent.removed")
                            : t("agent.disabledInThread")
                      }
                      leading={
                        <>
                          <ProviderModelPicker
                            agents={agents}
                            value={pickerValue}
                            canManage={scopes.has("admin")}
                            canFavorite={canWrite}
                            disabled={!canWrite}
                            disabledReason={pickerReason}
                            hint={activeRun === undefined ? undefined : t("model.nextMessage")}
                            onChange={pick}
                            thinking={{
                              level: currentLevel,
                              onChange: (thinkingLevel) => {
                                if (pickerValue !== null)
                                  updateRemembered((remembered) =>
                                    rememberLevel(remembered, pickerValue, thinkingLevel),
                                  );
                                void thread.send({
                                  type: "thread.setThinkingLevel",
                                  commandId: newId(),
                                  threadId,
                                  thinkingLevel,
                                });
                              },
                            }}
                            ultracode={{
                              value: currentUltracode,
                              onChange: (ultracode) =>
                                void thread.send({
                                  type: "thread.setUltracode",
                                  commandId: newId(),
                                  threadId,
                                  ultracode,
                                }),
                            }}
                            speed={{
                              value: currentSpeed,
                              onChange: (speed) =>
                                void thread.send({
                                  type: "thread.setSpeed",
                                  commandId: newId(),
                                  threadId,
                                  speed,
                                }),
                            }}
                            context={{
                              value: currentContextWindow,
                              onChange: (contextWindow) => {
                                if (pickerValue !== null)
                                  updateRemembered((remembered) =>
                                    rememberContext(remembered, pickerValue, contextWindow),
                                  );
                                void thread.send({
                                  type: "thread.setContextWindow",
                                  commandId: newId(),
                                  threadId,
                                  contextWindow,
                                });
                              },
                            }}
                          />
                          <RuntimeModePicker
                            value={currentRuntimeMode}
                            unavailable={!approvals}
                            disabled={!canWrite}
                            smartApprove={smartApprove}
                            onChange={pickRuntimeMode}
                          />
                        </>
                      }
                      trailing={
                        (compaction !== "empty" || projection.thread.context !== undefined) && (
                          <ContextMeter
                            context={projection.thread.context}
                            stats={threadStats.stats}
                            windowSize={contextWindowSize}
                            state={compaction}
                            canWrite={canWrite && !agentMissing && !agentOff}
                            lastCompaction={
                              latestCompaction(projection.turnItems) ??
                              state.olderRuns.findLast(
                                (digest) => digest.lead?.type === "compaction",
                              )?.lead ??
                              undefined
                            }
                            autoCompactPercent={autoCompactPercent}
                            onCompact={compact}
                            running={activeRun !== undefined}
                            inspecting={threadStats.inspecting}
                            onInspect={threadStats.inspect}
                          />
                        )
                      }
                      attachments={{
                        imagesBlocked: imagesBlocked(selectedModel(agents, pickerValue))
                          ? t("attach.blocked")
                          : undefined,
                      }}
                      menus={{
                        agentId: currentAgentId,
                        projectId: projection.thread.projectId,
                        threadId,
                        compact: compaction === "ready" || compaction === "queue",
                        plan: !planUnsupported,
                      }}
                      plan={{ on: planOn, unsupported: planUnsupported, onChange: setPlanMode }}
                      goal={{
                        available: agent?.capabilities.goal === true,
                        asksApproval: approvals && currentRuntimeMode !== "full-access",
                      }}
                      rewinding={
                        rewinding === null || rewind === null
                          ? null
                          : {
                              nonce: rewinding.nonce,
                              banner: (
                                <RewindBar
                                  key={rewinding.nonce}
                                  laterTurns={rewind.laterTurns(rewinding.runId)}
                                  loadPreview={() => rewind.preview(rewinding.runId)}
                                  restoreFiles={rewinding.restoreFiles}
                                  onRestoreFilesChange={(restoreFiles) =>
                                    setRewinding({ ...rewinding, restoreFiles })
                                  }
                                />
                              ),
                              onCancel: () => setRewinding(null),
                              onSend: (text, attachments) => {
                                setRewinding(null);
                                rewindRun(rewinding.runId, {
                                  message: { text, attachments },
                                  restoreFiles: rewinding.restoreFiles,
                                });
                              },
                              onSendInNewThread:
                                rewind.fork === null
                                  ? null
                                  : (text, attachments) => {
                                      setRewinding(null);
                                      void forkThread(
                                        { before: rewinding.runId },
                                        { text, attachments },
                                      );
                                    },
                            }
                      }
                      onSend={(text, attachments, options) => {
                        // `/compact [说明]` 是压缩命令,不当作消息
                        const instructions =
                          attachments.length === 0 ? parseCompactCommand(text) : null;
                        if (instructions !== null && compaction !== "empty")
                          return compact(instructions);
                        // `/plan` 开关计划模式;`/plan 说明` 开启计划并发出说明
                        const plan = planUnsupported ? null : parsePlanCommand(text);
                        if (plan === "" && attachments.length === 0) return setPlanMode(!planOn);
                        const planned = plan !== null && plan !== "";
                        if (planned && !planOn) setPlanMode(true);
                        void thread.send({
                          type: "message.dispatch",
                          commandId: newId(),
                          threadId,
                          runId: newId(),
                          itemId: newId(),
                          text: planned ? plan : text,
                          ...(attachments.length === 0 ? {} : { attachments }),
                          ...(options?.steer === true ? { steer: true } : {}),
                        });
                      }}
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
                </div>
              </main>
            </SplitPanel>
            {panelOpen && (
              <>
                <SplitHandle orientation="horizontal" hidden={maximizedNow} />
                <SplitPanel
                  id="panel"
                  defaultSize="540px"
                  minSize="320px"
                  maxSize="75%"
                  fixedPixels
                >
                  <FadeIn fill from="right">
                    {rightPanel.panel}
                  </FadeIn>
                </SplitPanel>
              </>
            )}
          </SplitGroup>
          {rightPanel.confirmDialog}
        </div>
      </BrowserLinkContext.Provider>
    </FileLinkContext.Provider>
  );
}
