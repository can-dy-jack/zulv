import type { ShellState } from "@zulv/client-runtime/shellStore";
import type { Project, RunStatus, ShellThread } from "@zulv/contracts";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  GitBranch,
  Search,
  Settings,
  SquarePen,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { AddProjectDialog } from "./AddProjectDialog.tsx";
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
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

/** 28px 按钮和搜索框里的主图标统一 15px;行内与小按钮里的辅助图标统一 13px。 */
const CONTROL_ICON = { size: 15, strokeWidth: 1.75, "aria-hidden": true } as const;
const INLINE_ICON = { size: 13, strokeWidth: 1.75, "aria-hidden": true } as const;

/** 第二行里值得点名的运行状态;已完成/已中断/没跑过靠圆点和时间就够了。 */
const SHOWN_STATUSES: ReadonlySet<string> = new Set(["starting", "running", "waiting", "failed"]);

interface ThreadRowProps {
  readonly item: ShellThread;
  readonly selected: boolean;
  /** 已收纳的行:只有标题和时间。 */
  readonly slim: boolean;
  /** 显示在第二行的项目名(按项目筛选时为空)。 */
  readonly project: string;
  readonly now: number;
  /** 没有写权限就没有收纳按钮。 */
  readonly canWrite: boolean;
  readonly onSelect: (threadId: string) => void;
}

function ThreadRow({ item, selected, slim, project, now, canWrite, onSelect }: ThreadRowProps) {
  const { t } = useTranslation();
  const { formatDateTime, formatRelativeTime } = useDateTimeFormat();
  const { thread, latestRun } = item;
  const status = latestRun?.status ?? "none";
  const showStatus = !slim && SHOWN_STATUSES.has(status);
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
        <span className={styles.titleRow}>
          {!slim && (
            <span
              className={styles.dot}
              data-status={status}
              title={latestRun == null ? "" : t(`status.run.${latestRun.status}`)}
            />
          )}
          <span
            className={styles.threadTitle}
            data-generating={thread.titleRegeneration !== undefined || undefined}
          >
            {thread.title}
          </span>
          <time className={styles.time} dateTime={activityAt} title={formatDateTime(activityAt)}>
            {formatRelativeTime(activityAt, now)}
          </time>
        </span>
        {!slim && (showStatus || project !== "" || thread.worktree !== undefined) && (
          <span className={styles.meta}>
            {showStatus && (
              <span className={styles.status} data-status={status}>
                {t(`status.run.${status as RunStatus}`)}
              </span>
            )}
            {showStatus && project !== "" && (
              <span className={styles.metaSep} aria-hidden>
                ·
              </span>
            )}
            {project !== "" && <span className={styles.projectTag}>{project}</span>}
            {thread.worktree !== undefined && (
              <span className={styles.branch} title={thread.worktree.path}>
                <GitBranch {...INLINE_ICON} />
                <span>{thread.worktree.branch}</span>
              </span>
            )}
          </span>
        )}
      </button>
      {canWrite && (settled || canSettle(item)) && (
        <Button
          variant="ghost"
          size="xs"
          icon
          className={styles.rowAction}
          aria-label={toggleLabel}
          title={toggleLabel}
          onClick={toggle}
        >
          {settled ? <ArchiveRestore {...INLINE_ICON} /> : <Archive {...INLINE_ICON} />}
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
  onOpenPalette,
}: SidebarProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const scopes = useScopes();
  const [dialog, setDialog] = useState<"add-project" | null>(null);
  const [query, setQuery] = useState("");
  const now = useMinuteClock();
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
    <aside className={styles.root} inert={collapsed}>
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
      <div className={styles.list} ref={list} onKeyDown={onListKeyDown}>
        {active.map((item) => (
          <ThreadRow
            key={item.thread.id}
            item={item}
            selected={item.thread.id === selectedThreadId}
            slim={false}
            project={scope === null ? labelOf(item.thread.projectId) : ""}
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
              <ChevronRight
                {...INLINE_ICON}
                className={styles.chevron}
                data-open={settledExpanded}
              />
              <span>{t("sidebar.settled")}</span>
              <span className={styles.count}>{settled.length}</span>
            </button>
            {shownSettled.length > 0 && (
              <div className={styles.settledList}>
                {shownSettled.map((item) => (
                  <ThreadRow
                    key={item.thread.id}
                    item={item}
                    selected={item.thread.id === selectedThreadId}
                    slim
                    project=""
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
        <Button variant="ghost" onClick={onOpenSettings}>
          <Settings {...CONTROL_ICON} />
          {t("sidebar.settings")}
        </Button>
        <Tooltip
          side="top"
          align="end"
          trigger={
            <Button
              variant="ghost"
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
