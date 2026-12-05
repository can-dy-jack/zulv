import type { ShellState } from "@zulv/client-runtime/shellStore";
import type { Project } from "@zulv/contracts";
import { GitBranch, Search, Settings, SquarePen, X } from "lucide-react";
import { useState, type FormEvent, type KeyboardEvent } from "react";
import { useScopes } from "./hooks.ts";
import { errorText } from "./i18n/messages.ts";
import { useTranslation } from "./i18n/index.ts";
import styles from "./Sidebar.module.css";
import { useCommands } from "./commands/registry.ts";
import { formatShortcut, isMacPlatform, SHORTCUTS } from "./commands/shortcuts.ts";
import { ProjectScopePicker } from "./ProjectScopePicker.tsx";
import { filterSidebarThreads, projectLabel } from "./sidebarThreads.ts";
import { Dialog } from "./ui/Dialog.tsx";

function AddProjectDialog({
  open,
  onOpenChange,
  onAddProject,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onAddProject: (path: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (path.trim() === "") return;
    try {
      await onAddProject(path.trim());
      setPath("");
      setError(null);
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("sidebar.addProject")}
      description={t("sidebar.addProjectDescription")}
    >
      <form className={styles.addForm} onSubmit={(event) => void submit(event)}>
        <input
          autoFocus
          placeholder={t("sidebar.pathPlaceholder")}
          value={path}
          onChange={(event) => setPath(event.target.value)}
        />
        {error !== null && <div className="form-error">{error}</div>}
        <button type="submit" className="primary" disabled={path.trim() === ""}>
          {t("sidebar.add")}
        </button>
      </form>
    </Dialog>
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
  const { projects, threads } = state.shell;
  const canAdmin = scopes.has("admin");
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

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && query !== "") {
      event.preventDefault();
      setQuery("");
    } else if (event.key === "Enter" && searching && visible[0] !== undefined) {
      event.preventDefault();
      onSelect(visible[0].thread.id);
    }
  };

  const empty = (() => {
    if (visible.length > 0) return null;
    if (searching) return <div className={styles.empty}>{t("sidebar.noMatchingThreads")}</div>;
    if (scope !== null)
      return (
        <div className={styles.empty}>
          {t("sidebar.noThreadsInProject", { project: projectLabel(scope, noProject) })}
          <button type="button" className={styles.emptyAction} onClick={() => onScopeChange(null)}>
            {t("sidebar.showAllProjects")}
          </button>
        </div>
      );
    if (projects.length === 0)
      return (
        <div className={styles.empty}>
          {t("sidebar.noProjects")}
          {canAdmin && (
            <button type="button" className={styles.emptyAction} onClick={openAddProject}>
              {t("sidebar.addProject")}
            </button>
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
            <button
              type="button"
              className={styles.clearSearch}
              aria-label={t("sidebar.clearSearch")}
              title={t("sidebar.clearSearch")}
              onClick={() => setQuery("")}
            >
              <X size={12} strokeWidth={2} aria-hidden />
            </button>
          )}
        </label>
        <ProjectScopePicker
          projects={projects}
          scope={scope}
          onScopeChange={onScopeChange}
          onAddProject={canAdmin ? openAddProject : undefined}
        />
        {scopes.has("write") && (
          <button
            type="button"
            className={styles.iconButton}
            aria-label={t("sidebar.newThread")}
            title={`${t("sidebar.newThread")} (${formatShortcut(SHORTCUTS["new-thread"].keys, isMacPlatform())})`}
            onClick={onNewThread}
          >
            <SquarePen size={15} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </div>
      <div className={styles.list}>
        {visible.map(({ thread, latestRun }) => (
          <button
            key={thread.id}
            type="button"
            className={styles.thread}
            data-active={thread.id === selectedThreadId}
            onClick={() => onSelect(thread.id)}
          >
            <span
              className={styles.dot}
              data-status={latestRun?.status ?? "none"}
              title={latestRun == null ? "" : t(`status.run.${latestRun.status}`)}
            />
            <span className={styles.threadTitle}>{thread.title}</span>
            {thread.worktree !== undefined && (
              <span className={styles.branch} title={thread.worktree.path}>
                <GitBranch size={11} strokeWidth={1.75} aria-hidden />
                {thread.worktree.branch}
              </span>
            )}
            {scope === null && (
              <span className={styles.projectTag}>{labelOf(thread.projectId)}</span>
            )}
          </button>
        ))}
        {empty}
      </div>
      <footer className={styles.footer}>
        <button type="button" className={styles.footerButton} onClick={onOpenSettings}>
          <Settings size={14} strokeWidth={1.75} aria-hidden />
          {t("sidebar.settings")}
        </button>
        <button
          type="button"
          className={`${styles.footerButton} ${styles.footerEnd}`}
          aria-label={t("sidebar.commandPalette")}
          title={t("sidebar.commandPalette")}
          onClick={onOpenPalette}
        >
          <Search size={14} strokeWidth={1.75} aria-hidden />
          <kbd className={styles.kbd}>
            {formatShortcut(SHORTCUTS.palette.keys, isMacPlatform())}
          </kbd>
        </button>
      </footer>
      <AddProjectDialog
        open={dialog === "add-project"}
        onOpenChange={closeDialog}
        onAddProject={onAddProject}
      />
    </aside>
  );
}
