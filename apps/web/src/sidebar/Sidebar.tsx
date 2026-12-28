import type { ShellState } from "@zulv/client-runtime/shellStore";
import {
  MAX_THREAD_TITLE_CHARS,
  type AgentInfo,
  type Project,
  type ShellThread,
} from "@zulv/contracts";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Copy,
  CopyPlus,
  GitBranch,
  Hash,
  Pencil,
  Pin,
  PinOff,
  RefreshCw,
  ShieldQuestion,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
// 高频入口用 Kubai 的线性图标(悬停所在按钮时有动画);按图标单独引入,开发时不加载整个库
import ChartBar from "kubai-icons-react/line/icons/chart-bar";
import Gauge from "kubai-icons-react/line/icons/gauge";
import Search from "kubai-icons-react/line/icons/search";
import Settings from "kubai-icons-react/line/icons/settings";
import SquarePen from "kubai-icons-react/line/icons/square-pen";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { newId, useScopes } from "../state/hooks.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import styles from "./Sidebar.module.css";
import { isMacPlatform, useShortcuts, withShortcutHint } from "../commands/shortcuts.ts";
import { ProjectScopePicker } from "./ProjectScopePicker.tsx";
import { connection, shell } from "../state/runtime.ts";
import { errorText } from "../i18n/messages.ts";
import { useDeleteThread } from "../thread/DeleteThread.tsx";
import { TitleInput } from "../thread/TitleInput.tsx";
import { ContextMenu } from "../ui/ContextMenu.tsx";
import type { MenuItem } from "../ui/Menu.tsx";
import {
  agentsOfThread,
  canSettle,
  duplicateTitle,
  filterSidebarThreads,
  partitionSidebarThreads,
  projectLabel,
  sidebarActivityAt,
  useMinuteClock,
  useSettledOpen,
} from "./sidebarThreads.ts";
import { useAgents } from "../agents/agents.ts";
import { UpdatesButton } from "../agents/UpdatesButton.tsx";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { PandaMascot } from "../composer/mascot/PandaMascot.tsx";
import { useThreadViewPrefs } from "../thread/threadViewPrefs.ts";
import { reportFailure } from "../ui/reportFailure.ts";
import { DecorSlot } from "../theme/decor/DecorSlot.tsx";

/** 三级图标:控件(搜索框、顶栏与底栏按钮)16px,行内操作按钮 14px,标题行和折叠箭头这类辅助图标 12px。 */
/** 控件一级现在都是 Kubai 图标:悬停所在按钮时播放动画,不在按钮里的(搜索框里的放大镜)不动。 */
const CONTROL_ICON = { size: 16, strokeWidth: 1.75, trigger: "auto" } as const;
const ACTION_ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;
const INLINE_ICON = { size: 12, strokeWidth: 1.75, "aria-hidden": true } as const;

/** 顶行右侧值得点名的运行状态,占掉相对时间的位置;已完成、已中断、没跑过只显示时间。 */
const STATUS_ICONS = {
  starting: CircleDashed,
  running: CircleDashed,
  waiting: ShieldQuestion,
  failed: CircleAlert,
} as const;
type ShownStatus = keyof typeof STATUS_ICONS;
const isShownStatus = (status: string): status is ShownStatus => status in STATUS_ICONS;

interface ThreadRowProps {
  readonly item: ShellThread;
  readonly selected: boolean;
  /** 已收纳的行:一行,只有项目图标、标题和时间。 */
  readonly slim: boolean;
  readonly project: Project | undefined;
  /** 显示在顶行的项目名。 */
  readonly projectName: string;
  /** 线程用过的 Provider,最早的在前、当前的在最后;还没拿到列表或已被删除的不在里面,为空就不显示图标。 */
  readonly agents: ReadonlyArray<AgentInfo>;
  readonly now: number;
  /** 没有写权限就没有收纳按钮,也没有右键菜单。 */
  readonly canWrite: boolean;
  readonly onSelect: (threadId: string) => void;
  /** 正在就地改名。 */
  readonly renaming: boolean;
  readonly onRename: (title: string) => void;
  readonly onCancelRename: () => void;
  /** 右键菜单的项,打开时现算。 */
  readonly menuItems: () => ReadonlyArray<MenuItem>;
  /** 右键菜单关上时焦点要不要回到原处(选了"重命名"就不回,交给输入框)。 */
  readonly restoreFocus: () => boolean;
}

function ThreadRow({
  item,
  selected,
  slim,
  project,
  projectName,
  agents,
  now,
  canWrite,
  onSelect,
  renaming,
  onRename,
  onCancelRename,
  menuItems,
  restoreFocus,
}: ThreadRowProps) {
  const { t } = useTranslation();
  const { formatDateTime, formatRelativeTime } = useDateTimeFormat();
  const { thread, latestRun } = item;
  const status = latestRun?.status ?? "none";
  const shownStatus = !slim && isShownStatus(status) ? status : null;
  const activityAt = sidebarActivityAt(item);
  const settled = thread.settledAt !== undefined;
  const toggleLabel = settled ? t("sidebar.unsettle") : t("sidebar.settle");
  const toggle = () =>
    reportFailure(
      settled ? shell.unsettleThread(thread.id) : shell.settleThread(thread.id),
      `settle:${thread.id}`,
      t(settled ? "toast.unsettleFailed" : "toast.settleFailed"),
    );
  // 从命令面板、前进后退等地方切到这条线程时,把它滚进可见范围(已经看得见就不动)
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const pinned = thread.pinnedAt !== undefined;
  const title = renaming ? (
    <TitleInput
      title={thread.title}
      label={t("thread.header.renameLabel")}
      className={styles.titleInput}
      onCommit={onRename}
      onCancel={onCancelRename}
    />
  ) : (
    <span
      className={styles.threadTitle}
      data-generating={thread.titleRegeneration !== undefined || undefined}
    >
      {thread.title}
    </span>
  );
  const StatusIcon = shownStatus === null ? null : STATUS_ICONS[shownStatus];
  // 顶行右侧:有值得点名的状态就显示它,否则是相对时间;悬停时被收纳按钮盖住
  const pinMark = pinned ? (
    <span className={styles.pinMark} title={t("sidebar.pinned")}>
      <Pin {...INLINE_ICON} />
    </span>
  ) : null;
  const slot =
    shownStatus !== null && StatusIcon !== null ? (
      <span className={styles.status} data-status={shownStatus}>
        <StatusIcon {...INLINE_ICON} className={styles.statusIcon} />
        {t(`status.run.${shownStatus}`)}
      </span>
    ) : (
      <time className={styles.time} dateTime={activityAt} title={formatDateTime(activityAt)}>
        {formatRelativeTime(activityAt, now)}
      </time>
    );
  // Provider 图标放在卡片右下角(有分支行时在分支行末尾,否则在标题行末尾);
  // 中途换过 Provider 的,此前用过的排在前面,小一号、灰、更淡,当前的在最后
  const agentIcons =
    agents.length === 0 ? null : (
      <span className={styles.agentIcons}>
        {agents.map((agent, index) => {
          const current = index === agents.length - 1;
          return (
            <span
              key={agent.id}
              className={styles.agentIcon}
              data-current={current || undefined}
              title={agent.name}
            >
              <ProviderIcon agent={agent} size={current ? "sm" : "xs"} />
            </span>
          );
        })}
      </span>
    );
  const projectIcon =
    project === undefined ? null : (
      <span className={styles.projectIcon}>
        <ProjectIcon project={project} size={16} />
      </span>
    );
  const content = slim ? (
    <>
      {projectIcon}
      {title}
      <span className={styles.slot}>{slot}</span>
    </>
  ) : (
    <>
      <span className={styles.topLine}>
        {projectIcon}
        <span className={styles.projectName}>{projectName}</span>
        <span className={styles.slot}>
          {pinMark}
          {slot}
        </span>
      </span>
      <span className={styles.titleLine}>
        {title}
        {thread.worktree === undefined && agentIcons}
      </span>
      {thread.worktree !== undefined && (
        <span className={styles.meta}>
          <span className={styles.branch} title={thread.worktree.path}>
            <GitBranch {...INLINE_ICON} />
            <span>{thread.worktree.branch}</span>
          </span>
          {agentIcons}
        </span>
      )}
    </>
  );
  return (
    <ContextMenu items={menuItems} disabled={!canWrite || renaming} restoreFocus={restoreFocus}>
      <div className={styles.row} data-slim={slim} data-pinned={pinned || undefined}>
        {renaming ? (
          // 改名时外层不能是按钮(按钮里放不了输入框),换成同样外观的 div
          <div className={styles.thread} data-active={selected} data-renaming>
            {content}
          </div>
        ) : (
          <button
            ref={button}
            type="button"
            className={styles.thread}
            data-thread-row
            data-active={selected}
            aria-current={selected ? "page" : undefined}
            onClick={() => onSelect(thread.id)}
          >
            {content}
          </button>
        )}
        {canWrite && !renaming && (settled || canSettle(item)) && (
          <Button
            variant="ghost"
            size="sm"
            icon={settled}
            className={styles.rowAction}
            aria-label={toggleLabel}
            title={toggleLabel}
            onClick={toggle}
          >
            {settled ? (
              <Undo2 {...ACTION_ICON} />
            ) : (
              <>
                <Check {...ACTION_ICON} />
                {toggleLabel}
              </>
            )}
          </Button>
        )}
      </div>
    </ContextMenu>
  );
}

/** 菜单项的图标(行内按钮那一级,14px)。 */
const menuIcon = (Icon: typeof Pin): ReactNode => <Icon {...ACTION_ICON} />;

interface SidebarProps {
  readonly state: ShellState;
  readonly selectedThreadId: string | null;
  readonly collapsed: boolean;
  /** 当前筛选的项目;null = 全部项目。 */
  readonly scope: Project | null;
  readonly onScopeChange: (projectId: string | null) => void;
  readonly onSelect: (threadId: string) => void;
  readonly onNewThread: () => void;
  /** 打开"添加项目"对话框。 */
  readonly onAddProject: () => void;
  readonly onOpenSettings: () => void;
  readonly onOpenUsage: () => void;
  readonly onOpenVersions: () => void;
  readonly onOpenPalette: () => void;
  /** 隐藏功能:右键"用量统计"按钮打开提示词词云。 */
  readonly onOpenPromptCloud: () => void;
}

export function Sidebar({
  state,
  selectedThreadId,
  collapsed,
  scope,
  onScopeChange,
  onSelect,
  onNewThread,
  onAddProject,
  onOpenSettings,
  onOpenUsage,
  onOpenVersions,
  onOpenPromptCloud,
  onOpenPalette,
}: SidebarProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const { bindings: shortcuts } = useShortcuts();
  const { mascot: mascotOn, mascotSpot } = useThreadViewPrefs();
  // 熊猫被从按钮上拎走了(拖拽或飞行中)
  const [pandaAway, setPandaAway] = useState(false);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const scopes = useScopes();
  const [query, setQuery] = useState("");
  const now = useMinuteClock();
  const agentList = useAgents();
  const { projects, threads } = state.shell;
  const canAdmin = scopes.has("admin");
  const canWrite = scopes.has("write");

  // 右键菜单:改名、置顶、收纳、复制对话、复制路径/分支/ID、删除
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const keepFocus = useRef(false);
  const restoreFocus = () => {
    const restore = !keepFocus.current;
    keepFocus.current = false;
    return restore;
  };
  const report = (promise: Promise<unknown>) =>
    void promise.catch((reason: unknown) => setActionError(errorText(reason)));
  const deletion = useDeleteThread({
    onDelete: (target, discardWorktree) =>
      report(
        connection.request("dispatchCommand", {
          type: "thread.delete",
          commandId: newId(),
          threadId: target.threadId,
          discardWorktree,
        }),
      ),
  });
  const rename = (threadId: string, title: string) => {
    setRenamingId(null);
    report(shell.renameThread(threadId, title));
  };
  // 复制对话:把整段对话(到最近一个已结束的回合为止)和设置复制成一个新对话,然后打开它
  const duplicate = ({ thread, latestRun }: ShellThread) => {
    const threadId = newId();
    report(
      connection
        .request("dispatchCommand", {
          type: "thread.fork",
          commandId: newId(),
          threadId,
          sourceThreadId: thread.id,
          throughRunId: latestRun?.id ?? null,
          title: duplicateTitle(
            thread.title,
            t("sidebar.menu.duplicateSuffix"),
            MAX_THREAD_TITLE_CHARS,
          ),
        })
        .then(() => onSelect(threadId)),
    );
  };
  const copy = (text: string) => report(navigator.clipboard?.writeText(text) ?? Promise.resolve());
  const menuFor = (item: ShellThread) => (): MenuItem[] => {
    const { thread, latestRun } = item;
    const settledNow = thread.settledAt !== undefined;
    const pinnedNow = thread.pinnedAt !== undefined;
    // 侧栏只知道最近一个开始了的回合;排队中的由服务端把关(收纳、删除会被拒绝)
    const idle = canSettle(item);
    const busyHint = idle ? {} : { hint: t("sidebar.menu.busy") };
    const worktree = thread.worktree;
    return [
      {
        label: t("thread.header.rename"),
        icon: menuIcon(Pencil),
        onSelect: () => {
          keepFocus.current = true;
          setRenamingId(thread.id);
        },
      },
      ...(latestRun !== null && thread.titleRegeneration === undefined
        ? [
            {
              label: t("thread.header.regenerateTitle"),
              icon: menuIcon(RefreshCw),
              onSelect: () => report(shell.regenerateThreadTitle(thread.id)),
            },
          ]
        : []),
      {
        label: pinnedNow ? t("thread.header.unpin") : t("thread.header.pin"),
        icon: menuIcon(pinnedNow ? PinOff : Pin),
        separatorBefore: true,
        onSelect: () =>
          report(pinnedNow ? shell.unpinThread(thread.id) : shell.pinThread(thread.id)),
      },
      {
        label: settledNow ? t("thread.header.unsettle") : t("thread.header.settle"),
        icon: menuIcon(settledNow ? Undo2 : CircleCheck),
        disabled: !settledNow && !idle,
        ...(settledNow ? {} : busyHint),
        onSelect: () =>
          report(settledNow ? shell.unsettleThread(thread.id) : shell.settleThread(thread.id)),
      },
      {
        label: t("sidebar.menu.duplicate"),
        icon: menuIcon(CopyPlus),
        disabled: !idle,
        ...busyHint,
        onSelect: () => duplicate(item),
      },
      {
        label: t("thread.header.copyWorkspacePath"),
        icon: menuIcon(Copy),
        separatorBefore: true,
        onSelect: () => copy(worktree?.path ?? thread.cwd),
      },
      ...(worktree === undefined
        ? []
        : [
            {
              label: t("thread.header.copyBranch"),
              icon: menuIcon(GitBranch),
              onSelect: () => copy(worktree.branch),
            },
          ]),
      {
        label: t("thread.header.copyThreadId"),
        icon: menuIcon(Hash),
        onSelect: () => copy(thread.id),
      },
      {
        label: t("deleteThread.label"),
        icon: menuIcon(Trash2),
        danger: true,
        disabled: !idle || deletion.loading !== null,
        ...(idle ? {} : { hint: t("deleteThread.busy") }),
        separatorBefore: true,
        onSelect: () => {
          setActionError(null);
          deletion.begin({ threadId: thread.id, worktree });
        },
      },
    ];
  };
  const rowActions = (item: ShellThread) => ({
    renaming: renamingId === item.thread.id,
    onRename: (title: string) => rename(item.thread.id, title),
    onCancelRename: () => setRenamingId(null),
    menuItems: menuFor(item),
    restoreFocus,
  });
  const shownError = deletion.error ?? actionError;

  const noProject = t("sidebar.noProject");
  const labels = new Map(projects.map((project) => [project.id, projectLabel(project, noProject)]));
  const labelOf = (projectId: string) => labels.get(projectId) ?? "";
  const projectById = new Map(projects.map((project) => [project.id, project]));
  const searching = query.trim() !== "";
  const visible = filterSidebarThreads(threads, { query, scope, labelOf });
  const { active, settled } = partitionSidebarThreads(visible);
  const [settledOpen, setSettledOpen] = useSettledOpen();
  // 搜索时已收纳的匹配项直接展开;收起时当前打开的那条仍然留着,不然选中的线程会凭空消失
  const settledExpanded = settledOpen || searching;
  const shownSettled = settledExpanded
    ? settled
    : settled.filter((item) => item.thread.id === selectedThreadId);

  const first = active[0] ?? settled[0];
  const list = useRef<HTMLDivElement>(null);
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("[data-thread-row]") ?? [])];
  // 搜索框里按 ↓ 进列表;列表里 ↑↓ 在线程之间移动,到顶再 ↑ 回搜索框;搜索中按 Esc 清空并回搜索框
  const search = useRef<HTMLInputElement>(null);
  const clearSearch = () => {
    setQuery("");
    search.current?.focus();
  };
  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && query !== "" && !event.defaultPrevented) {
      event.preventDefault();
      clearSearch();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const all = rows();
    const index = all.findIndex((row) => row === document.activeElement);
    if (index === -1) return;
    event.preventDefault();
    if (event.key === "ArrowDown") all[Math.min(index + 1, all.length - 1)]?.focus();
    else if (index === 0) search.current?.focus();
    else all[index - 1]?.focus();
  };
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      const [firstRow] = rows();
      if (firstRow !== undefined) {
        event.preventDefault();
        firstRow.focus();
      }
    } else if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      setQuery("");
    } else if (event.key === "Enter" && searching && first !== undefined) {
      event.preventDefault();
      onSelect(first.thread.id);
    }
  };

  const empty = (() => {
    if (visible.length > 0) return null;
    if (searching) return <div className={styles.empty}>{t("sidebar.noMatchingThreads")}</div>;
    if (scope !== null)
      return (
        <div className={styles.empty}>
          {t("sidebar.noThreadsInProject", { project: projectLabel(scope, noProject) })}
          <Button size="sm" onClick={() => onScopeChange(null)}>
            {t("sidebar.showAllProjects")}
          </Button>
        </div>
      );
    if (projects.length === 0)
      return (
        <div className={styles.empty}>
          {t("sidebar.noProjects")}
          {canAdmin && (
            <Button size="sm" onClick={onAddProject}>
              {t("sidebar.addProject")}
            </Button>
          )}
        </div>
      );
    return <div className={styles.empty}>{t("sidebar.noThreads")}</div>;
  })();

  const newThreadLabel = t("sidebar.newThread");
  const hugged = mascotOn && mascotSpot.kind === "new-thread";
  const paletteTooltip = withShortcutHint(t("sidebar.commandPalette"), shortcuts.palette, mac);

  return (
    <aside className={styles.root} data-density="compact" inert={collapsed}>
      <div className={styles.toolbar}>
        <Tooltip
          align="end"
          trigger={
            <Button
              variant="ghost"
              icon
              aria-label={t("sidebar.commandPalette")}
              onClick={onOpenPalette}
            >
              <Search {...CONTROL_ICON} />
            </Button>
          }
        >
          {paletteTooltip}
        </Tooltip>
      </div>
      <div className={styles.header}>
        <label className={styles.search}>
          <Search {...CONTROL_ICON} className={styles.searchIcon} />
          <input
            ref={search}
            className={styles.searchInput}
            type="text"
            value={query}
            placeholder={t("sidebar.searchPlaceholder")}
            aria-label={t("sidebar.searchPlaceholder")}
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
          />
          {query !== "" && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label={t("sidebar.clearSearch")}
              title={t("sidebar.clearSearch")}
              onClick={clearSearch}
            >
              <X {...INLINE_ICON} />
            </Button>
          )}
        </label>
        <div className={styles.headerActions}>
          <ProjectScopePicker
            projects={projects}
            scope={scope}
            onScopeChange={onScopeChange}
            onAddProject={canAdmin ? onAddProject : undefined}
          />
          {canWrite && (
            <span className={styles.newThread}>
              <Tooltip
                align="end"
                trigger={
                  <Button
                    variant="ghost"
                    icon
                    aria-label={newThreadLabel}
                    data-mascot-perch="new-thread"
                    className={hugged && !pandaAway ? styles.hugged : undefined}
                    disabled={hugged && !pandaAway}
                    onClick={onNewThread}
                  >
                    <SquarePen {...CONTROL_ICON} />
                  </Button>
                }
              >
                {withShortcutHint(newThreadLabel, shortcuts["new-thread"], mac)}
              </Tooltip>
              {hugged && (
                <PandaMascot
                  spot={mascotSpot}
                  activity="idle"
                  ducked={false}
                  typing={false}
                  onDetachedChange={setPandaAway}
                />
              )}
            </span>
          )}
        </div>
        <DecorSlot slot="sidebar-header" />
      </div>
      {shownError !== null && (
        <div className={styles.error} role="alert">
          <span>{shownError}</span>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("common.close")}
            title={t("common.close")}
            onClick={() => {
              setActionError(null);
              deletion.clearError();
            }}
          >
            <X {...INLINE_ICON} />
          </Button>
        </div>
      )}
      <div className={styles.list} ref={list} onKeyDown={onListKeyDown}>
        {active.map((item) => (
          <ThreadRow
            key={item.thread.id}
            item={item}
            selected={item.thread.id === selectedThreadId}
            slim={false}
            project={projectById.get(item.thread.projectId)}
            projectName={labelOf(item.thread.projectId)}
            agents={agentsOfThread(agentList, item)}
            now={now}
            canWrite={canWrite}
            onSelect={onSelect}
            {...rowActions(item)}
          />
        ))}
        {empty}
        {settled.length > 0 && (
          <div className={styles.settled}>
            <button
              type="button"
              className={styles.sectionHeader}
              aria-expanded={settledExpanded}
              disabled={searching}
              onClick={() => setSettledOpen(!settledOpen)}
            >
              <span>{t("sidebar.settled")}</span>
              <span className={styles.count}>{settled.length}</span>
              <ChevronDown
                {...INLINE_ICON}
                className={styles.chevron}
                data-open={settledExpanded}
              />
            </button>
            {shownSettled.length > 0 && (
              <div className={styles.settledList}>
                {shownSettled.map((item) => (
                  <ThreadRow
                    key={item.thread.id}
                    item={item}
                    selected={item.thread.id === selectedThreadId}
                    slim
                    project={projectById.get(item.thread.projectId)}
                    projectName=""
                    agents={[]}
                    now={now}
                    canWrite={canWrite}
                    onSelect={onSelect}
                    {...rowActions(item)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <footer className={styles.footer}>
        <Tooltip
          side="top"
          align="start"
          trigger={
            <Button
              variant="ghost"
              size="lg"
              icon
              aria-label={t("sidebar.settings")}
              onClick={onOpenSettings}
            >
              <Settings {...CONTROL_ICON} />
            </Button>
          }
        >
          {t("sidebar.settings")}
        </Tooltip>
        <Tooltip
          side="top"
          trigger={
            <Button
              variant="ghost"
              size="lg"
              icon
              aria-label={t("sidebar.usage")}
              onClick={onOpenUsage}
            >
              <Gauge {...CONTROL_ICON} />
            </Button>
          }
        >
          {t("sidebar.usage")}
        </Tooltip>
        {/* 隐藏菜单:右键这个按钮(触屏长按)才有。外面套一层是因为 Tooltip 不转发右键事件 */}
        <ContextMenu items={() => [{ label: t("promptCloud.title"), onSelect: onOpenPromptCloud }]}>
          <span className={styles.hiddenMenu}>
            <Tooltip
              side="top"
              trigger={
                <Button
                  variant="ghost"
                  size="lg"
                  icon
                  aria-label={t("sidebar.tokens")}
                  aria-current={pathname === "/tokens" ? "page" : undefined}
                  onClick={() => void navigate({ to: "/tokens" })}
                >
                  <ChartBar {...CONTROL_ICON} />
                </Button>
              }
            >
              {t("sidebar.tokens")}
            </Tooltip>
          </span>
        </ContextMenu>
        <DecorSlot slot="sidebar-footer" />
        {canAdmin && <UpdatesButton onOpen={onOpenVersions} />}
      </footer>
      {deletion.dialog}
    </aside>
  );
}
