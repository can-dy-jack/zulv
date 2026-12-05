import type { ShellState } from "@zulv/client-runtime/shellStore";
import { ChevronRight, Folder, FolderPlus, GitBranch, Plus, Search, Settings } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useScopes } from "./hooks.ts";
import { errorText } from "./i18n/messages.ts";
import { useTranslation } from "./i18n/index.ts";
import styles from "./Sidebar.module.css";
import { useCommands } from "./commands/registry.ts";
import { formatShortcut, isMacPlatform, SHORTCUTS } from "./commands/shortcuts.ts";
import { Dialog } from "./ui/Dialog.tsx";
import { Menu } from "./ui/Menu.tsx";

const COLLAPSED_KEY = "zulv.collapsed-projects";

function useCollapsedProjects(): [ReadonlySet<string>, (projectId: string) => void] {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const toggle = (projectId: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(projectId)) next.add(projectId);
      localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      return next;
    });
  return [collapsed, toggle];
}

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
  readonly onSelect: (threadId: string) => void;
  readonly onCreateThread: (projectId: string, worktree: boolean) => void;
  readonly onAddProject: (path: string) => Promise<void>;
  readonly onOpenSettings: () => void;
  readonly onOpenPalette: () => void;
}

export function Sidebar({
  state,
  selectedThreadId,
  collapsed,
  onSelect,
  onCreateThread,
  onAddProject,
  onOpenSettings,
  onOpenPalette,
}: SidebarProps) {
  const { t } = useTranslation();
  const scopes = useScopes();
  const [collapsedProjects, toggleProject] = useCollapsedProjects();
  const [dialog, setDialog] = useState<"add-project" | null>(null);
  const { projects, threads } = state.shell;
  const canWrite = scopes.has("write");
  useCommands([
    {
      id: "add-project",
      title: t("commands.addProject"),
      group: t("groups.project"),
      enabled: scopes.has("admin"),
      run: () => setDialog("add-project"),
    },
  ]);
  const closeDialog = (open: boolean) => !open && setDialog(null);

  return (
    <aside className={styles.root} inert={collapsed}>
      <div className={styles.toolbar} />
      <div className={styles.sectionHeader}>
        <span>{t("sidebar.projects")}</span>
        {scopes.has("admin") && (
          <button
            type="button"
            className={styles.iconButton}
            aria-label={t("sidebar.addProject")}
            title={t("sidebar.addProject")}
            onClick={() => setDialog("add-project")}
          >
            <FolderPlus size={15} strokeWidth={1.75} aria-hidden />
          </button>
        )}
      </div>
      <div className={styles.list}>
        {projects.map((project) => {
          const open = !collapsedProjects.has(project.id);
          const projectThreads = threads.filter((item) => item.thread.projectId === project.id);
          return (
            <section key={project.id} className={styles.project}>
              <div className={styles.projectHeader}>
                <button
                  type="button"
                  className={styles.projectToggle}
                  aria-expanded={open}
                  title={project.rootPath}
                  onClick={() => toggleProject(project.id)}
                >
                  <ChevronRight
                    size={14}
                    strokeWidth={1.75}
                    className={styles.chevron}
                    data-open={open}
                    aria-hidden
                  />
                  <Folder size={14} strokeWidth={1.75} aria-hidden />
                  <span className={styles.projectName}>{project.name}</span>
                </button>
                {canWrite &&
                  (project.isGit ? (
                    <Menu
                      trigger={
                        <button
                          type="button"
                          className={`${styles.iconButton} ${styles.projectAction}`}
                          aria-label={t("sidebar.newThread")}
                          title={t("sidebar.newThread")}
                        >
                          <Plus size={15} strokeWidth={1.75} aria-hidden />
                        </button>
                      }
                      items={[
                        {
                          label: t("sidebar.newThreadItem"),
                          hint: t("sidebar.newThreadHint"),
                          onSelect: () => onCreateThread(project.id, false),
                        },
                        {
                          label: t("sidebar.newWorktreeItem"),
                          hint: t("sidebar.newWorktreeHint"),
                          icon: <GitBranch size={14} strokeWidth={1.75} aria-hidden />,
                          onSelect: () => onCreateThread(project.id, true),
                        },
                      ]}
                    />
                  ) : (
                    <button
                      type="button"
                      className={`${styles.iconButton} ${styles.projectAction}`}
                      aria-label={t("sidebar.newThread")}
                      title={t("sidebar.newThread")}
                      onClick={() => onCreateThread(project.id, false)}
                    >
                      <Plus size={15} strokeWidth={1.75} aria-hidden />
                    </button>
                  ))}
              </div>
              {open &&
                projectThreads.map(({ thread, latestRun }) => (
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
                  </button>
                ))}
              {open && projectThreads.length === 0 && (
                <div className={styles.emptyThreads}>{t("sidebar.noThreads")}</div>
              )}
            </section>
          );
        })}
        {projects.length === 0 && <div className="empty">{t("sidebar.noProjects")}</div>}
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
