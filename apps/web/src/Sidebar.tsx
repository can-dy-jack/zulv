import type { ShellState } from "@zulv/client-runtime/shellStore";
import { useState, type FormEvent } from "react";
import { AccessPanel } from "./AccessPanel.tsx";
import { AppearancePanel } from "./AppearancePanel.tsx";
import { useScopes } from "./hooks.ts";

const statusLabels: Record<string, string> = {
  starting: "启动中",
  running: "运行中",
  waiting: "等待审批",
  completed: "已完成",
  failed: "失败",
  interrupted: "已中断",
  queued: "排队中",
  cancelled: "已取消",
};

interface SidebarProps {
  readonly state: ShellState;
  readonly selectedThreadId: string | null;
  readonly onSelect: (threadId: string) => void;
  readonly onCreateThread: (projectId: string, worktree: boolean) => void;
  readonly onAddProject: (path: string) => Promise<void>;
}

export function Sidebar({
  state,
  selectedThreadId,
  onSelect,
  onCreateThread,
  onAddProject,
}: SidebarProps) {
  const scopes = useScopes();
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { projects, threads } = state.shell;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (path.trim() === "") return;
    try {
      await onAddProject(path.trim());
      setPath("");
      setError(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  return (
    <aside className="sidebar">
      <div className="sidebar-titlebar" />
      <div className="sidebar-body">
        {scopes.has("admin") && (
          <form className="add-project" onSubmit={(event) => void submit(event)}>
            <input
              placeholder="项目目录的绝对路径"
              value={path}
              onChange={(event) => setPath(event.target.value)}
            />
            <button type="submit">添加</button>
          </form>
        )}
        {error !== null && <div className="form-error">{error}</div>}
        {projects.map((project) => (
          <section key={project.id} className="project">
            <header className="project-header">
              <span title={project.rootPath}>{project.name}</span>
              <span className="project-actions">
                {scopes.has("write") && (
                  <button type="button" onClick={() => onCreateThread(project.id, false)}>
                    新线程
                  </button>
                )}
                {scopes.has("write") && project.isGit && (
                  <button
                    type="button"
                    title="在独立的 git worktree 里工作,不影响项目目录和其他线程"
                    onClick={() => onCreateThread(project.id, true)}
                  >
                    + worktree
                  </button>
                )}
              </span>
            </header>
            {threads
              .filter((item) => item.thread.projectId === project.id)
              .map(({ thread, latestRun }) => (
                <button
                  key={thread.id}
                  type="button"
                  className={thread.id === selectedThreadId ? "thread-item active" : "thread-item"}
                  onClick={() => onSelect(thread.id)}
                >
                  <span
                    className={`dot dot-${latestRun?.status ?? "none"}`}
                    title={
                      latestRun === null || latestRun === undefined
                        ? ""
                        : statusLabels[latestRun.status]
                    }
                  />
                  {thread.title}
                  {thread.worktree !== undefined && (
                    <span className="branch-tag" title={thread.worktree.path}>
                      {thread.worktree.branch}
                    </span>
                  )}
                </button>
              ))}
          </section>
        ))}
        {projects.length === 0 && <div className="empty">先添加一个本地目录作为项目</div>}
        <AccessPanel />
        <AppearancePanel />
      </div>
    </aside>
  );
}
