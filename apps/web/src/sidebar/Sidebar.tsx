import type { ShellState } from "@zulv/client-runtime/shellStore";
import type { AgentInfo, AgentList, Project, ShellThread, Thread } from "@zulv/contracts";
import {
  Check,
  ChevronDown,
  CircleAlert,
  CircleDashed,
  GitBranch,
  Search,
  Settings,
  Gauge,
  Coins,
  PackageCheck,
  ShieldQuestion,
  SquarePen,
  Undo2,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AddProjectDialog } from "./AddProjectDialog.tsx";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useScopes } from "../state/hooks.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import styles from "./Sidebar.module.css";
import { useCommands } from "../commands/registry.ts";
import { formatShortcut, isMacPlatform, SHORTCUTS } from "../commands/shortcuts.ts";
import { ProjectScopePicker } from "./ProjectScopePicker.tsx";
import { shell } from "../state/runtime.ts";
import {
  canSettle,
  filterSidebarThreads,
  partitionSidebarThreads,
  projectLabel,
  sidebarActivityAt,
  useMinuteClock,
  useSettledOpen,
} from "./sidebarThreads.ts";
import { agentOfThread, useAgents } from "../agents/agents.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

/** 照 Dispatch 的三级图标:控件(搜索框、顶栏与底栏按钮)16px,行内操作按钮 14px,标题行和折叠箭头这类辅助图标 12px。 */
const CONTROL_ICON = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const;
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
  /** 没有写权限就没有收纳按钮。 */
  readonly canWrite: boolean;
  readonly onSelect: (threadId: string) => void;
}

/** 线程用过的 Provider:此前跑过回合的(最早的在前)加当前的;列表里已找不到的跳过。 */
function agentsOfThread(list: AgentList | null, thread: Thread): AgentInfo[] {
  if (list === null) return [];
  const current = agentOfThread(list, thread.agentId);
  const previous = (thread.previousAgentIds ?? []).flatMap((id) => {
    const agent = list.agents.find((candidate) => candidate.id === id);
    return agent === undefined || agent.id === current?.id ? [] : [agent];
  });
  return current === undefined ? previous : [...previous, current];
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
    void (settled ? shell.unsettleThread(thread.id) : shell.settleThread(thread.id)).catch(
      () => {},
    );
  // 从命令面板、前进后退等地方切到这条线程时,把它滚进可见范围(已经看得见就不动)
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (selected) button.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const title = (
    <span
      className={styles.threadTitle}
      data-generating={thread.titleRegeneration !== undefined || undefined}
    >
      {thread.title}
    </span>
  );
  const StatusIcon = shownStatus === null ? null : STATUS_ICONS[shownStatus];
  // 顶行右侧:有值得点名的状态就显示它,否则是相对时间;悬停时被收纳按钮盖住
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
  // 照 Dispatch:Provider 图标放在卡片右下角(有分支行时在分支行末尾,否则在标题行末尾);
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
  return (
    <div className={styles.row} data-slim={slim}>
      <button
        ref={button}
        type="button"
        className={styles.thread}
        data-thread-row
        data-active={selected}
        aria-current={selected ? "page" : undefined}
        onClick={() => onSelect(thread.id)}
      >
        {slim ? (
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
              <span className={styles.slot}>{slot}</span>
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
        )}
      </button>
      {canWrite && (settled || canSettle(item)) && (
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
  );
}

interface SidebarProps {
  readonly state: ShellState;
  readonly selectedThreadId: string | null;
  readonly collapsed: boolean;
  /** 当前筛选的项目;null = 全部项目。 */
  readonly scope: Project | null;
  readonly onScopeChange: (projectId: string | null) => void;
  readonly onSelect: (threadId: string) => void;
  readonly onNewThread: () => void;
  readonly onAddProject: (path: string) => Promise<void>;
  readonly onOpenSettings: () => void;
  readonly onOpenUsage: () => void;
  readonly onOpenVersions: () => void;
  readonly onOpenPalette: () => void;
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
  onOpenPalette,
}: SidebarProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const scopes = useScopes();
  const [dialog, setDialog] = useState<"add-project" | null>(null);
  const [query, setQuery] = useState("");
  const now = useMinuteClock();
  const agentList = useAgents();
  const { projects, threads } = state.shell;
  const canAdmin = scopes.has("admin");
  const canWrite = scopes.has("write");
  useCommands([
    {
      id: "add-project",
      title: t("commands.addProject"),
      group: t("groups.project"),
      enabled: canAdmin,
      run: () => setDialog("add-project"),
    },
  ]);
  const closeDialog = (open: boolean) => !open && setDialog(null);
  const openAddProject = () => setDialog("add-project");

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
            <Button size="sm" onClick={openAddProject}>
              {t("sidebar.addProject")}
            </Button>
          )}
        </div>
      );
    return <div className={styles.empty}>{t("sidebar.noThreads")}</div>;
  })();

  const newThreadLabel = t("sidebar.newThread");
  const paletteShortcut = formatShortcut(SHORTCUTS.palette.keys, mac);

  return (
    <aside className={styles.root} data-density="compact" inert={collapsed}>
      <div className={styles.toolbar} />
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
            onAddProject={canAdmin ? openAddProject : undefined}
          />
          {canWrite && (
            <Tooltip
              align="end"
              trigger={
                <Button variant="ghost" icon aria-label={newThreadLabel} onClick={onNewThread}>
                  <SquarePen {...CONTROL_ICON} />
                </Button>
              }
            >
              {`${newThreadLabel} (${formatShortcut(SHORTCUTS["new-thread"].keys, mac)})`}
            </Tooltip>
          )}
        </div>
      </div>
      <div className={styles.list} ref={list} onKeyDown={onListKeyDown}>
        {active.map((item) => (
          <ThreadRow
            key={item.thread.id}
            item={item}
            selected={item.thread.id === selectedThreadId}
            slim={false}
            project={projectById.get(item.thread.projectId)}
            projectName={labelOf(item.thread.projectId)}
            agents={agentsOfThread(agentList, item.thread)}
            now={now}
            canWrite={canWrite}
            onSelect={onSelect}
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
              <Coins {...CONTROL_ICON} />
            </Button>
          }
        >
          {t("sidebar.tokens")}
        </Tooltip>
        {canAdmin && (
          <Tooltip
            side="top"
            trigger={
              <Button
                variant="ghost"
                size="lg"
                icon
                aria-label={t("sidebar.versions")}
                data-agent-versions-trigger
                onClick={onOpenVersions}
              >
                <PackageCheck {...CONTROL_ICON} />
              </Button>
            }
          >
            {t("sidebar.versions")}
          </Tooltip>
        )}
        <Tooltip
          side="top"
          align="end"
          trigger={
            <Button
              variant="ghost"
              size="lg"
              className={styles.footerEnd}
              aria-label={t("sidebar.commandPalette")}
              onClick={onOpenPalette}
            >
              <Search {...CONTROL_ICON} />
              <kbd className={styles.kbd}>{paletteShortcut}</kbd>
            </Button>
          }
        >
          {`${t("sidebar.commandPalette")} (${paletteShortcut})`}
        </Tooltip>
      </footer>
      <AddProjectDialog
        open={dialog === "add-project"}
        onOpenChange={closeDialog}
        projects={projects}
        onAddProject={onAddProject}
      />
    </aside>
  );
}
