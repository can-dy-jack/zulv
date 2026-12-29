import {
  DEFAULT_TERMINAL_ID,
  type Project,
  type Run,
  type ThreadProjection,
  type TurnDiff,
  type GitStatus,
} from "@zulv/contracts";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { BrowserSurface } from "../browser/BrowserSurface.tsx";
import { browserStore, newBrowserSurfaceId, useBrowserVersion } from "../browser/browserStore.ts";
import { browserPrefsController } from "../browser/browserPrefs.ts";
import { browserMode } from "../browser/driver.ts";
import { previewable } from "@zulv/shared/browser";
import { portOpenIn } from "../browser/threadPorts.ts";
import { useThreadPorts } from "../browser/useThreadPorts.ts";
import { useTranslation } from "../i18n/index.ts";
import { DiffPanel } from "../panels/DiffPanel.tsx";
import { FileTree } from "../panels/FileTree.tsx";
import { GitPanel } from "../panels/GitPanel.tsx";
import { RightPanel, type SurfaceOption, type TabBadge } from "../panels/RightPanel.tsx";
import {
  activate,
  addBrowser,
  addTerminal,
  adoptBrowsers,
  adoptTerminals,
  browsersOf,
  closeSurfaces,
  focusPane,
  loadRightPanel,
  moveSurface,
  nextTerminalId,
  openDiff,
  openFile,
  openFileTree,
  openGit,
  removeTerminal,
  saveRightPanel,
  setBrowserUrl,
  setDiffScope,
  setOpen,
  splitTerminal,
  terminalNumber,
  terminalSurfaceId,
  terminalsOf,
  toggleOpen,
  toggleTerminal,
  type SurfaceKind,
  type DiffScope,
  type RightPanelState,
  type SplitDirection,
  type Surface,
} from "../panels/rightPanelState.ts";
import type { FileTarget } from "../panels/fileLinks.ts";
import { TerminalSurface } from "../panels/TerminalSurface.tsx";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Select } from "../ui/Select.tsx";

// 带着 highlight.js,用到时才加载
const FileView = lazy(() => import("../panels/FileView.tsx"));

interface Options {
  readonly threadId: string;
  readonly projection: ThreadProjection | null;
  readonly project: Project | undefined;
  /** 当前连接有没有终端权限。 */
  readonly canTerminal: boolean;
  /** 当前连接能不能发消息(网页版的内置浏览器要开转发端口,需要它)。 */
  readonly canWrite: boolean;
  readonly getTurnDiff: (runId: string, path?: string) => Promise<TurnDiff>;
  /** 线程工作目录的 Git 状态和重新读取(源代码管理标签页用)。 */
  readonly gitStatus: GitStatus | null;
  readonly refreshGitStatus: () => void;
}

/** 对话详情卡片里的一个终端(分屏的每一格各算一个)。 */
export interface DetailTerminal {
  readonly surfaceId: string;
  readonly terminalId: string;
  /** 编号名("终端 2")。 */
  readonly name: string;
  /** 前台在跑的命令;空闲是 null。 */
  readonly running: string | null;
}

/** 对话详情卡片里的一个浏览器标签页。 */
export interface DetailBrowser {
  readonly surfaceId: string;
  readonly title: string;
  readonly url: string;
  readonly favicon: string | null;
  /** agent 开的标签页。 */
  readonly agent: boolean;
  /** agent 正在(刚刚)操作它。 */
  readonly agentActive: boolean;
}

interface PendingClose {
  /** 确认后要关的标签页;只关一格时是 null。 */
  readonly surfaceIds: ReadonlyArray<string> | null;
  readonly terminalIds: ReadonlyArray<string>;
  /** 还在跑命令的终端:(显示名, 命令名)。 */
  readonly busy: ReadonlyArray<{ readonly title: string; readonly label: string }>;
}

const killTerminal = (threadId: string, terminalId: string) =>
  void connection.request("closeTerminal", { threadId, terminalId }).catch(() => {});

/**
 * 线程右侧面板的状态和接线(终端、diff、文件、浏览器都是里面的标签页,见 `panels/rightPanelState.ts`):
 * 状态按线程记在 localStorage;终端标签页对上服务端还活着的终端;关掉还在跑命令的终端前先问。
 */
export function useThreadRightPanel({
  threadId,
  projection,
  project,
  canTerminal,
  canWrite,
  getTurnDiff,
  gitStatus,
  refreshGitStatus,
}: Options) {
  const { t } = useTranslation();
  const [state, setState] = useState<RightPanelState>(() => loadRightPanel(threadId));
  /** 各终端前台在跑的命令名(服务端推的,不存)。 */
  const [labels, setLabels] = useState<Readonly<Record<string, string | null>>>({});
  const [pendingClose, setPendingClose] = useState<PendingClose | null>(null);
  /** 服务端还记着的终端 id:新终端编号要避开它们。 */
  const serverIds = useRef<string[]>([]);
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => saveRightPanel(threadId, state), [threadId, state]);

  // 对齐服务端:还活着却没有标签页的终端补成标签页(本地记录被清掉、在别的设备上开的)。
  // `fresh`:服务端报的前台命令覆盖本地的(不在当前页的终端没订阅输出流,本地记的会过期)
  const syncTerminals = useCallback(
    (fresh: boolean, live: () => boolean = () => true) => {
      connection.request("listTerminals", { threadId }).then(
        (terminals) => {
          if (!live()) return;
          serverIds.current = terminals.map((terminal) => terminal.terminalId);
          const running = terminals.filter((terminal) => terminal.exited === null);
          const server = Object.fromEntries(
            running.map((terminal) => [terminal.terminalId, terminal.label]),
          );
          setLabels((current) => (fresh ? { ...current, ...server } : { ...server, ...current }));
          setState((current) =>
            adoptTerminals(
              current,
              running.map((terminal) => terminal.terminalId),
            ),
          );
        },
        () => {},
      );
    },
    [threadId],
  );
  useEffect(() => {
    if (!canTerminal) return;
    let live = true;
    syncTerminals(false, () => live);
    return () => {
      live = false;
    };
  }, [canTerminal, syncTerminals]);

  const newTerminalId = () => nextTerminalId(stateRef.current, serverIds.current);

  // 对齐活着的浏览器实例:没有标签页的补成标签页(网页弹窗、agent 开的,要切过去的切过去),
  // 网页里导航了就记下新地址(刷新、被回收后按它重新加载)
  const browserVersion = useBrowserVersion();
  useEffect(() => {
    const live = browserStore.list(threadId);
    if (live.length === 0) return;
    const activation = browserStore.takeActivation(threadId);
    setState((current) => {
      let next = adoptBrowsers(current, live);
      for (const browser of live)
        if (browser.url !== "" && browser.url !== "about:blank")
          next = setBrowserUrl(next, browser.surfaceId, browser.url);
      return activation === null ? next : activate(next, activation);
    });
  }, [threadId, browserVersion]);

  const titleOfTerminal = useCallback(
    (terminalId: string) => {
      const label = labels[terminalId];
      if (label !== null && label !== undefined) return label;
      const n = terminalNumber(terminalId) ?? (terminalId === DEFAULT_TERMINAL_ID ? 1 : null);
      return n === null ? terminalId : t("terminal.numbered", { n });
    },
    [labels, t],
  );
  /** 终端的编号名("终端 2"),不随正在跑的命令变:确认框和"添加到对话"里用。 */
  const nameOfTerminal = (terminalId: string) => {
    const n = terminalNumber(terminalId) ?? (terminalId === DEFAULT_TERMINAL_ID ? 1 : null);
    return n === null ? terminalId : t("terminal.numbered", { n });
  };
  const titleOfBrowser = (surfaceId: string, url: string) => {
    const title = browserStore.view(threadId, surfaceId)?.title;
    if (title !== undefined && title !== "") return title;
    if (url === "") return t("browser.newTab");
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  };
  const titleOf = (surface: Surface) =>
    surface.kind === "terminal"
      ? titleOfTerminal(surface.activeTerminalId)
      : surface.kind === "file" && surface.path !== null
        ? surface.path.slice(surface.path.lastIndexOf("/") + 1)
        : surface.kind === "browser"
          ? titleOfBrowser(surface.id, surface.url)
          : t(`rightPanel.surface.${surface.kind}`);
  const faviconOf = (surface: Surface) =>
    surface.kind === "browser" ? (browserStore.view(threadId, surface.id)?.favicon ?? null) : null;
  const badgeOf = (surface: Surface): TabBadge | null => {
    if (surface.kind !== "browser" || surface.owner !== "agent") return null;
    return browserStore.view(threadId, surface.id)?.agentActive === true ? "agent-active" : "agent";
  };

  // ---- 可用性 ----
  const isGit = project?.isGit === true;
  const worktree = projection?.thread.worktree;
  const terminalUnavailable = canTerminal ? null : t("thread.panels.terminalUnavailable");
  const diffUnavailable = isGit ? null : t("thread.panels.diffNotGit");
  const gitUnavailable = isGit ? null : t("thread.panels.gitNotGit");
  // 列目录、读文件都要 write 权限
  const filesUnavailable = canWrite ? null : t("thread.panels.filesReadOnly");
  // 桌面版用 webview;网页版用服务端转发的预览(要能发消息的权限,页面不能是 https)
  const mode = browserMode();
  const browserUnavailable =
    mode === null
      ? t("thread.panels.browserHttps")
      : mode === "iframe" && !canWrite
        ? t("thread.panels.browserReadOnly")
        : null;
  const options: SurfaceOption[] = [
    { kind: "terminal", unavailable: terminalUnavailable },
    { kind: "diff", unavailable: diffUnavailable },
    { kind: "git", unavailable: gitUnavailable },
    { kind: "file", unavailable: filesUnavailable },
    { kind: "browser", unavailable: browserUnavailable },
  ];
  const defaultDiffScope: DiffScope =
    worktree === undefined ? { kind: "latest" } : { kind: "branch" };

  // ---- 关闭(还在跑命令的先问) ----
  const finishClose = (pending: PendingClose) => {
    for (const terminalId of pending.terminalIds) killTerminal(threadId, terminalId);
    if (pending.surfaceIds !== null)
      for (const surfaceId of browsersOf(stateRef.current, pending.surfaceIds))
        browserStore.destroy(threadId, surfaceId);
    setLabels((current) => {
      const next = { ...current };
      for (const terminalId of pending.terminalIds) delete next[terminalId];
      return next;
    });
    setState((current) =>
      pending.surfaceIds === null
        ? pending.terminalIds.reduce(removeTerminal, current)
        : closeSurfaces(current, pending.surfaceIds),
    );
  };
  const requestClose = (surfaceIds: ReadonlyArray<string> | null, terminalIds: string[]) => {
    const busy = terminalIds.flatMap((terminalId) => {
      const label = labels[terminalId];
      return label === null || label === undefined
        ? []
        : [{ title: nameOfTerminal(terminalId), label }];
    });
    const pending = { surfaceIds, terminalIds, busy };
    if (busy.length > 0) setPendingClose(pending);
    else finishClose(pending);
  };
  const closeTabs = (surfaceIds: ReadonlyArray<string>) =>
    requestClose(surfaceIds, terminalsOf(stateRef.current, surfaceIds));
  const closePane = (terminalId: string) => requestClose(null, [terminalId]);

  // ---- 操作 ----
  const openBrowser = (url: string) => {
    if (browserUnavailable !== null) return;
    // 网页版只能预览服务端本机的地址:别的(局域网、公网)交给系统浏览器
    if (mode === "iframe" && url !== "" && !previewable(url))
      return void window.open(url, "_blank", "noopener,noreferrer");
    setState((current) => addBrowser(current, newBrowserSurfaceId(), url));
  };

  // 线程里检测到的本机服务:新标签页和对话详情里列出来;按偏好,新出现的直接打开
  const ports = useThreadPorts({
    threadId,
    enabled: browserUnavailable === null,
    onFresh: (fresh) => {
      const open = stateRef.current.surfaces.flatMap((surface) =>
        surface.kind === "browser" ? [surface.url] : [],
      );
      const port = fresh.findLast((candidate) => !portOpenIn(candidate, open));
      if (port !== undefined && browserPrefsController.store.getState().autoOpen)
        openBrowser(port.url);
    },
  });

  const add = (kind: SurfaceKind) => {
    if (kind === "terminal") {
      if (terminalUnavailable === null)
        setState((current) => addTerminal(current, newTerminalId()));
    } else if (kind === "browser") openBrowser("");
    else if (kind === "file") {
      if (filesUnavailable === null) setState(openFileTree);
    } else if (kind === "git") {
      if (gitUnavailable === null) setState(openGit);
    } else if (diffUnavailable === null) setState((current) => openDiff(current, defaultDiffScope));
  };
  const actions = {
    toggle: () => setState(toggleOpen),
    /** 打开面板并切到这个标签页(终端标签页可以同时聚焦其中一格)。 */
    focusSurface: (surfaceId: string, terminalId?: string) =>
      setState((current) => {
        const next = activate(current, surfaceId);
        return terminalId === undefined ? next : focusPane(next, surfaceId, terminalId);
      }),
    /** 重新读服务端的终端列表(对话详情卡片定期调,刷新不在当前页的终端在跑什么)。 */
    refreshTerminals: () => {
      if (canTerminal) syncTerminals(true);
    },
    toggleTerminal: () => {
      if (terminalUnavailable === null)
        setState((current) => toggleTerminal(current, newTerminalId()));
    },
    newTerminal: () => add("terminal"),
    /** 服务端关掉 agent 会话、新开一个填好接回命令的终端,然后把它显示出来。 */
    continueInTerminal: async () => {
      // 先问服务端:别的设备开的终端也要避开
      const live = await connection.request("listTerminals", { threadId });
      const terminalId = nextTerminalId(
        stateRef.current,
        live.map((terminal) => terminal.terminalId),
      );
      await connection.request("continueInTerminal", { threadId, terminalId, cols: 80, rows: 24 });
      setState((current) =>
        activate(adoptTerminals(current, [terminalId]), terminalSurfaceId(terminalId)),
      );
    },
    /** 新开一个浏览器标签页;不给地址是新标签页(对话和终端里的本机链接用的是带地址的)。 */
    openBrowser: (url = "") => openBrowser(url),
    openGit: () => add("git"),
    openDiff: (scope?: DiffScope) => {
      if (diffUnavailable === null)
        setState((current) => openDiff(current, scope ?? defaultDiffScope));
    },
    /** 在文件标签页里打开(对话里的文件链接用);只有一个文件标签页,已有就换掉。 */
    openFile: (target: FileTarget) => setState((current) => openFile(current, target, Date.now())),
    setMaximized: (maximized: boolean) =>
      setState((current) => (current.open ? { ...current, maximized } : current)),
    close: () => setState((current) => setOpen(current, false)),
  };

  // ---- diff 标签页的内容 ----
  const runs = projection?.runs;
  const checkpoints = projection?.checkpoints;
  const changedRuns = useMemo(() => {
    const changed = new Set(
      (checkpoints ?? []).filter((c) => c.files.length > 0).map((c) => c.runId),
    );
    return (runs ?? []).filter((run) => changed.has(run.id)).sort((a, b) => b.ordinal - a.ordinal);
  }, [runs, checkpoints]);
  // 整分支 diff 每结束一轮重新取一次(它看的是工作区的当前状态)
  const finishedRuns = (runs ?? []).filter((run) => run.completedAt !== null).length;

  const renderDiff = (scope: DiffScope) => (
    <DiffSurface
      threadId={threadId}
      scope={scope}
      worktree={worktree !== undefined}
      changedRuns={changedRuns}
      finishedRuns={finishedRuns}
      getTurnDiff={getTurnDiff}
      onScope={(next) => setState((current) => setDiffScope(current, next))}
      onOpenFile={(path) =>
        setState((current) => openFile(current, { path, line: null }, Date.now()))
      }
    />
  );

  const mac = isMacPlatform();
  const renderSurface = (surface: Surface): ReactNode =>
    surface.kind === "diff" ? (
      renderDiff(surface.scope)
    ) : surface.kind === "git" ? (
      <GitPanel
        threadId={threadId}
        status={gitStatus}
        refresh={refreshGitStatus}
        canWrite={canWrite}
        worktree={worktree}
        projectId={projection?.thread.projectId ?? ""}
      />
    ) : surface.kind === "browser" ? (
      <BrowserSurface
        key={surface.id}
        threadId={threadId}
        surfaceId={surface.id}
        url={surface.url}
        owner={surface.owner}
        ports={ports}
        onNavigate={(url) => setState((current) => setBrowserUrl(current, surface.id, url))}
      />
    ) : surface.kind === "file" ? (
      surface.path === null ? (
        projection === null ? (
          <div className="empty">{t("common.loading")}</div>
        ) : (
          <FileTree
            key={threadId}
            threadId={threadId}
            projectId={projection.thread.projectId}
            status={gitStatus}
            revision={finishedRuns}
            onOpenFile={(path) =>
              setState((current) => openFile(current, { path, line: null }, Date.now()))
            }
          />
        )
      ) : (
        <Suspense fallback={null}>
          <FileView
            threadId={threadId}
            path={surface.path}
            line={surface.line}
            openedAt={surface.openedAt}
            onBack={() => setState(openFileTree)}
          />
        </Suspense>
      )
    ) : (
      <TerminalSurface
        key={surface.id}
        threadId={threadId}
        surface={surface}
        titleOf={titleOfTerminal}
        splitShortcut={mac ? { horizontal: "⌘D", vertical: "⌘⇧D" } : null}
        onFocusPane={(terminalId) =>
          setState((current) => focusPane(current, surface.id, terminalId))
        }
        onSplit={(direction: SplitDirection) =>
          setState((current) => splitTerminal(current, surface.id, newTerminalId(), direction))
        }
        onNew={() => add("terminal")}
        onClosePane={closePane}
        onLabel={(terminalId, label) =>
          setLabels((current) =>
            current[terminalId] === label ? current : { ...current, [terminalId]: label },
          )
        }
        onExit={(terminalId) => {
          // 进程自己退出了(敲了 exit):关掉这一格,并让服务端忘掉它
          killTerminal(threadId, terminalId);
          setLabels((current) => {
            const next = { ...current };
            delete next[terminalId];
            return next;
          });
          setState((current) => removeTerminal(current, terminalId));
        }}
      />
    );

  const panel = (
    <RightPanel
      state={state}
      options={options}
      titleOf={titleOf}
      faviconOf={faviconOf}
      badgeOf={badgeOf}
      onActivate={(id) => setState((current) => activate(current, id))}
      onClose={closeTabs}
      onMove={(from, to) => setState((current) => moveSurface(current, from, to))}
      onAdd={add}
      renderSurface={renderSurface}
    />
  );

  const confirmDialog = (
    <Dialog
      open={pendingClose !== null}
      onOpenChange={(open) => !open && setPendingClose(null)}
      title={t("terminal.confirm.title")}
      description={
        pendingClose === null
          ? ""
          : pendingClose.busy.length === 1
            ? t("terminal.confirm.one", pendingClose.busy[0]!)
            : t("terminal.confirm.many", { count: pendingClose.busy.length })
      }
    >
      <div className="delete-actions">
        <Button
          variant="danger"
          onClick={() => {
            if (pendingClose !== null) finishClose(pendingClose);
            setPendingClose(null);
          }}
        >
          {t("terminal.confirm.close")}
        </Button>
        <Button onClick={() => setPendingClose(null)}>{t("common.cancel")}</Button>
      </div>
    </Dialog>
  );

  // ---- 对话详情卡片里的"后台任务" ----
  const terminals: DetailTerminal[] = state.surfaces.flatMap((surface) =>
    surface.kind === "terminal"
      ? surface.terminalIds.map((terminalId) => ({
          surfaceId: surface.id,
          terminalId,
          name: nameOfTerminal(terminalId),
          running: labels[terminalId] ?? null,
        }))
      : [],
  );
  const browsers: DetailBrowser[] = state.surfaces.flatMap((surface) => {
    if (surface.kind !== "browser") return [];
    const view = browserStore.view(threadId, surface.id);
    return [
      {
        surfaceId: surface.id,
        title: titleOfBrowser(surface.id, surface.url),
        url: surface.url,
        favicon: view?.favicon ?? null,
        agent: surface.owner === "agent",
        agentActive: view?.agentActive === true,
      },
    ];
  });
  const openUrls = state.surfaces.flatMap((surface) =>
    surface.kind === "browser" ? [surface.url] : [],
  );
  const services = (ports ?? []).filter((port) => !portOpenIn(port, openUrls));

  return {
    state,
    panel,
    terminals,
    browsers,
    services,
    confirmDialog,
    actions,
    diffUnavailable,
    terminalUnavailable,
    browserUnavailable,
  };
}

const scopeValue = (scope: DiffScope) =>
  scope.kind === "turn" ? `turn:${scope.runId}` : scope.kind;

function DiffSurface({
  threadId,
  scope,
  worktree,
  changedRuns,
  finishedRuns,
  getTurnDiff,
  onScope,
  onOpenFile,
}: {
  readonly threadId: string;
  readonly scope: DiffScope;
  readonly worktree: boolean;
  readonly changedRuns: ReadonlyArray<Run>;
  readonly finishedRuns: number;
  readonly getTurnDiff: (runId: string, path?: string) => Promise<TurnDiff>;
  readonly onScope: (scope: DiffScope) => void;
  readonly onOpenFile: (path: string) => void;
}) {
  const { t } = useTranslation();
  // 指定的那一轮被回退掉了,或者不是 worktree 线程却要看整分支:退回"最近一轮"
  const effective: DiffScope =
    (scope.kind === "turn" && !changedRuns.some((run) => run.id === scope.runId)) ||
    (scope.kind === "branch" && !worktree)
      ? { kind: "latest" }
      : scope;
  const runId =
    effective.kind === "turn"
      ? effective.runId
      : effective.kind === "latest"
        ? (changedRuns[0]?.id ?? null)
        : null;
  const load = useMemo(() => {
    if (effective.kind === "branch")
      return async () =>
        (await connection.request("getWorktreeDiff", { threadId })) ?? {
          patch: "",
          truncated: false,
        };
    return runId === null ? null : () => getTurnDiff(runId);
    // finishedRuns:整分支 diff 每结束一轮重取
  }, [effective.kind, runId, threadId, getTurnDiff, finishedRuns]);
  // diff 太大被截断时,界面用这两个补读剩下的文件
  const listFiles = useMemo(
    () =>
      load === null
        ? undefined
        : () =>
            connection.request("getDiffFileList", {
              threadId,
              ...(effective.kind === "branch" || runId === null ? {} : { runId }),
            }),
    [load, threadId, effective.kind, runId],
  );
  const loadFile = useMemo(() => {
    if (load === null) return undefined;
    if (effective.kind === "branch")
      return async (path: string) =>
        (await connection.request("getWorktreeDiff", { threadId, path })) ?? {
          patch: "",
          truncated: false,
        };
    return runId === null ? undefined : (path: string) => getTurnDiff(runId, path);
  }, [load, effective.kind, runId, threadId, getTurnDiff]);
  const options = [
    ...(worktree ? [{ value: "branch", label: t("diff.scopeBranch") }] : []),
    { value: "latest", label: t("diff.scopeLatest") },
    ...changedRuns.map((run) => ({
      value: `turn:${run.id}`,
      label: t("diff.scopeTurn", { n: run.ordinal }),
    })),
  ];
  return (
    <DiffPanel
      scope={
        <Select
          label={t("diff.scopeLabel")}
          value={scopeValue(effective)}
          options={options}
          onChange={(value) =>
            onScope(
              value === "branch" || value === "latest"
                ? { kind: value }
                : { kind: "turn", runId: value.slice("turn:".length) },
            )
          }
        />
      }
      load={load}
      listFiles={listFiles}
      loadFile={loadFile}
      empty={t("thread.panels.diffNoChanges")}
      onOpenFile={onOpenFile}
    />
  );
}
