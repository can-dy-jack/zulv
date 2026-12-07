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
import { useState, type KeyboardEvent } from "react";
import { AddProjectDialog } from "./AddProjectDialog.tsx";
import { useScopes } from "../state/hooks.ts";
import { formatDateTime, formatRelativeTime } from "../i18n/format.ts";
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
  return (
    <div className={styles.row} data-slim={slim}>
      <button
        type="button"
        className={styles.thread}
        data-active={selected}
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
            {project !== "" && <span className={styles.projectTag}>{project}</span>}
            {thread.worktree !== undefined && (
              <span className={styles.branch} title={thread.worktree.path}>
                <GitBranch size={11} strokeWidth={1.75} aria-hidden />
                {thread.worktree.branch}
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
          {settled ? (
            <ArchiveRestore size={13} strokeWidth={1.75} aria-hidden />
          ) : (
            <Archive size={13} strokeWidth={1.75} aria-hidden />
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
  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query !== "") {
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
          <Button size="xs" onClick={() => onScopeChange(null)}>
            {t("sidebar.showAllProjects")}
          </Button>
        </div>
      );
    if (projects.length === 0)
      return (
        <div className={styles.empty}>
          {t("sidebar.noProjects")}
          {canAdmin && (
            <Button size="xs" onClick={openAddProject}>
              {t("sidebar.addProject")}
            </Button>
          )}
        </div>
      );
    return <div className={styles.empty}>{t("sidebar.noThreads")}</div>;
  })();

  return (
    <aside className={styles.root} inert={collapsed}>
      <div className={styles.toolbar} />
      <div className={styles.header}>
        <label className={styles.search}>
          <Search size={14} strokeWidth={1.75} className={styles.searchIcon} aria-hidden />
          <input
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
              onClick={() => setQuery("")}
            >
              <X size={12} strokeWidth={1.75} aria-hidden />
            </Button>
          )}
        </label>
        <ProjectScopePicker
          projects={projects}
          scope={scope}
          onScopeChange={onScopeChange}
          onAddProject={canAdmin ? openAddProject : undefined}
        />
        {scopes.has("write") && (
          <Button
            variant="ghost"
            icon
            aria-label={t("sidebar.newThread")}
            title={`${t("sidebar.newThread")} (${formatShortcut(SHORTCUTS["new-thread"].keys, isMacPlatform())})`}
            onClick={onNewThread}
          >
            <SquarePen size={15} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
      </div>
      <div className={styles.list}>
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
      </div>
      {settled.length > 0 && (
        <div className={styles.settled}>
          <button
            type="button"
            className={styles.sectionHeader}
            aria-expanded={settledExpanded}
            onClick={() => !searching && setSettledOpen(!settledOpen)}
          >
            <ChevronRight
              size={12}
              strokeWidth={2}
              className={styles.chevron}
              data-open={settledExpanded}
              aria-hidden
            />
            <span>{t("sidebar.settled")}</span>
            <span className={styles.count}>{settled.length}</span>
          </button>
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
        </div>
      )}
      <footer className={styles.footer}>
        <Button variant="ghost" onClick={onOpenSettings}>
          <Settings size={14} strokeWidth={1.75} aria-hidden />
          {t("sidebar.settings")}
        </Button>
        <Button
          variant="ghost"
          className={styles.footerEnd}
          aria-label={t("sidebar.commandPalette")}
          title={t("sidebar.commandPalette")}
          onClick={onOpenPalette}
        >
          <Search size={14} strokeWidth={1.75} aria-hidden />
          <kbd className={styles.kbd}>
            {formatShortcut(SHORTCUTS.palette.keys, isMacPlatform())}
          </kbd>
        </Button>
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
