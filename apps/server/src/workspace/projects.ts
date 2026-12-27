import { isScratchProject, SCRATCH_PROJECT_ID, type Project, type Thread } from "@zulv/contracts";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { nowIso, type Db } from "../persistence/db.ts";
import { expandHome } from "./directories.ts";
import { messageText, ref } from "../messages.ts";
import { checkpointRef } from "./checkpoint.ts";
import { ensureWorktree, worktreeBaseRef } from "./worktree.ts";
import { copyIntoWorktree } from "./worktreeFiles.ts";
import { runWorktreeSetup } from "./worktreeSetup.ts";
import { beginWorktreeSetup, type WorktreeSetupProgress } from "./worktreeSetupState.ts";

interface ProjectRow {
  project_id: string;
  name: string;
  root_path: string;
  is_git: number;
  removed_at: string | null;
  worktree_setup: string | null;
  worktree_copy: string | null;
  worktree_teardown: string | null;
  default_thread_mode: string | null;
  icon_path: string | null;
}

const SELECT_PROJECT =
  "SELECT p.*, s.worktree_setup, s.worktree_copy, s.worktree_teardown, s.default_thread_mode, s.icon_path FROM projects p " +
  "LEFT JOIN project_settings s ON s.project_id = p.project_id";

const toProject = (row: ProjectRow): Project => ({
  id: row.project_id,
  name: row.name,
  rootPath: row.root_path,
  isGit: row.is_git === 1,
  ...(row.worktree_setup !== null && row.worktree_setup !== ""
    ? { worktreeSetup: row.worktree_setup }
    : {}),
  ...(row.worktree_copy !== null && row.worktree_copy !== ""
    ? { worktreeCopy: row.worktree_copy }
    : {}),
  ...(row.worktree_teardown !== null && row.worktree_teardown !== ""
    ? { worktreeTeardown: row.worktree_teardown }
    : {}),
  ...(row.default_thread_mode === "worktree" ? { defaultThreadMode: "worktree" as const } : {}),
  ...(row.icon_path !== null && row.icon_path !== "" ? { iconPath: row.icon_path } : {}),
});

/** 项目列表(不含已移除的)。 */
export function listProjects(db: Db): Project[] {
  return (
    db
      .prepare(`${SELECT_PROJECT} WHERE p.removed_at IS NULL ORDER BY p.created_at, p.project_id`)
      .all() as unknown as ProjectRow[]
  ).map(toProject);
}

/** 一个项目;已移除的当作不存在(不能再在里面建线程、改设置)。 */
export function getProject(db: Db, projectId: string): Project | null {
  const project = getProjectRecord(db, projectId);
  return project === null || project.removed ? null : project.project;
}

/**
 * 连已移除的也查:只给删线程的善后(`thread.cleanup`)用——移除项目时一起删掉的线程,
 * 它们的检查点 ref 和 worktree 要在项目移除之后照样清理干净。
 */
export function getProjectRecord(
  db: Db,
  projectId: string,
): { readonly project: Project; readonly removed: boolean } | null {
  const row = db.prepare(`${SELECT_PROJECT} WHERE p.project_id = ?`).get(projectId) as
    | ProjectRow
    | undefined;
  return row === undefined ? null : { project: toProject(row), removed: row.removed_at !== null };
}

function isGitWorkTree(cwd: string): boolean {
  try {
    return (
      execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      })
        .toString()
        .trim() === "true"
    );
  } catch {
    return false;
  }
}

/** 项目目录在仓库里的相对路径;仓库根是空串。子目录项目的 worktree 线程要把 cwd 定在对应的子目录里。 */
export function gitPrefix(cwd: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-prefix"], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    })
      .toString()
      .trim()
      .replace(/\/+$/, "");
  } catch {
    return "";
  }
}

/** 添加本地目录为项目;同一目录重复添加返回已有项目,移除过的恢复回来(id 不变,设置已在移除时清掉)。 */
export function addProject(db: Db, path: string): Project {
  let rootPath: string;
  try {
    // Windows 的路径不分大小写(`c:\code` 和 `C:\Code` 是同一个目录):用系统的 realpath 拿磁盘上的真实写法,
    // 和目录选择器(listDirectory)给的一致,免得同一个目录因为大小写不同被加成两个项目
    rootPath = (process.platform === "win32" ? realpathSync.native : realpathSync)(
      expandHome(path),
    );
    if (!statSync(rootPath).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new Error(`Not a directory: ${path}`);
  }
  const existing = db.prepare("SELECT * FROM projects WHERE root_path = ?").get(rootPath) as
    | Omit<
        ProjectRow,
        | "worktree_setup"
        | "worktree_copy"
        | "worktree_teardown"
        | "default_thread_mode"
        | "icon_path"
      >
    | undefined;
  if (existing !== undefined) {
    if (existing.removed_at !== null)
      db.prepare(
        "UPDATE projects SET removed_at = NULL, name = ?, is_git = ? WHERE project_id = ?",
      ).run(basename(rootPath), isGitWorkTree(rootPath) ? 1 : 0, existing.project_id);
    return getProject(db, existing.project_id)!;
  }

  const project: Project = {
    id: randomUUID(),
    name: basename(rootPath),
    rootPath,
    isGit: isGitWorkTree(rootPath),
  };
  db.prepare(
    "INSERT INTO projects (project_id, name, root_path, is_git, created_at) VALUES (?, ?, ?, ?, ?)",
  ).run(project.id, project.name, project.rootPath, project.isGit ? 1 : 0, nowIso());
  return project;
}

/**
 * "无项目"(scratch 项目):固定 id,根目录由服务端决定(`~/.zulv/scratch`)。幂等;
 * 根目录换了(ZULV_HOME 变了)就跟着更新。它不是 Git 仓库:没有 worktree,也没有检查点。
 */
export function ensureScratchProject(db: Db, root: string): Project {
  mkdirSync(root, { recursive: true });
  const rootPath = realpathSync(root);
  db.prepare(
    `INSERT INTO projects (project_id, name, root_path, is_git, created_at) VALUES (?, ?, ?, 0, ?)
     ON CONFLICT(project_id) DO UPDATE SET root_path = excluded.root_path`,
  ).run(SCRATCH_PROJECT_ID, "No project", rootPath, nowIso());
  return getProject(db, SCRATCH_PROJECT_ID)!;
}

/** 改项目的服务端设置;只动给定的字段。scratch 项目和非 Git 项目没有这些设置。 */
export function updateProject(
  db: Db,
  input: {
    projectId: string;
    worktreeSetup?: string;
    worktreeCopy?: string;
    worktreeTeardown?: string;
    defaultThreadMode?: "local" | "worktree";
    /** 空串 = 清除。 */
    iconPath?: string;
  },
): Project {
  const project = getProject(db, input.projectId);
  if (project === null) throw new Error(`Unknown project: ${input.projectId}`);
  if (isScratchProject(project)) throw new Error("The scratch project has no settings.");
  const needsGit =
    input.iconPath === undefined ||
    input.worktreeSetup !== undefined ||
    input.worktreeCopy !== undefined ||
    input.worktreeTeardown !== undefined ||
    input.defaultThreadMode !== undefined;
  if (needsGit && !project.isGit) throw new Error("Only Git projects have worktree settings.");
  db.prepare(
    `INSERT INTO project_settings
       (project_id, worktree_setup, worktree_copy, worktree_teardown, default_thread_mode, icon_path)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(project_id) DO UPDATE SET
       worktree_setup = excluded.worktree_setup,
       worktree_copy = excluded.worktree_copy,
       worktree_teardown = excluded.worktree_teardown,
       default_thread_mode = excluded.default_thread_mode,
       icon_path = excluded.icon_path`,
  ).run(
    input.projectId,
    input.worktreeSetup ?? project.worktreeSetup ?? "",
    input.worktreeCopy ?? project.worktreeCopy ?? "",
    input.worktreeTeardown ?? project.worktreeTeardown ?? "",
    input.defaultThreadMode ?? project.defaultThreadMode ?? "local",
    input.iconPath?.trim() ?? project.iconPath ?? "",
  );
  return getProject(db, input.projectId)!;
}

/**
 * 把项目从列表里移除(只打标记,目录不动):设置一并清掉。线程要先由调用方删掉
 * (见 workspace/projectRemoval.ts);"无项目"不能移除。
 */
export function markProjectRemoved(db: Db, projectId: string): void {
  if (isScratchProject({ id: projectId }))
    throw new Error("The scratch project cannot be removed.");
  db.prepare("UPDATE projects SET removed_at = ? WHERE project_id = ?").run(nowIso(), projectId);
  db.prepare("DELETE FROM project_settings WHERE project_id = ?").run(projectId);
}

export interface ThreadCwdReady {
  /** 创建后脚本失败时的输出末尾(脚本失败不让 run 失败,只是提示)。 */
  readonly setupFailed?: string;
}

// 同一线程的准备(建 worktree、跑创建后脚本)只进行一次:agent 的 provider-turn.start 和
// 终端的 openTerminal 会同时触发,后到者共享同一个 Promise,都等它结束。
const preparing = new Map<string, Promise<ThreadCwdReady>>();

/** 线程的 cwd 是惰性创建的(worktree、scratch 子目录):agent 或终端用它之前先确保它存在。 */
export function ensureThreadCwd(db: Db, thread: Thread): Promise<ThreadCwdReady> {
  if (thread.worktree === undefined) {
    const scratch = isScratchProject({ id: thread.projectId });
    return (scratch ? mkdir(thread.cwd, { recursive: true }) : Promise.resolve()).then(() => ({}));
  }
  const key = thread.worktree.path;
  const existing = preparing.get(key);
  if (existing !== undefined) return existing;
  const task = prepareThreadCwd(db, thread).finally(() => preparing.delete(key));
  preparing.set(key, task);
  return task;
}

async function prepareThreadCwd(db: Db, thread: Thread): Promise<ThreadCwdReady> {
  const worktree = thread.worktree!;
  const project = getProject(db, thread.projectId);
  if (project === null) throw new Error(messageText(ref("project.missing")));
  // 分支出来的线程:文件按复制过来的分支点检查点还原(thread.fork.prepare 先把 ref 复制过来;没有就从 HEAD 切)
  const fork = thread.forkedFrom;
  // 目录已经在就不用准备,也不记进度(没有东西可显示)
  const progress = existsSync(join(worktree.path, ".git"))
    ? undefined
    : beginWorktreeSetup(worktree.path, ["create", "copy", "setup"]);
  progress?.start("create");
  let created: boolean;
  try {
    ({ created } = await ensureWorktree(
      project.rootPath,
      thread.id,
      worktree,
      fork === undefined || fork.throughOrdinal === 0
        ? undefined
        : {
            checkpoint: checkpointRef(thread.id, fork.throughOrdinal, "final"),
            baseRef: worktreeBaseRef(fork.threadId),
          },
    ));
    // 子目录项目的 cwd 是 worktree 里的某个子目录;子目录可能没有已提交的文件而不存在
    if (thread.cwd !== worktree.path) await mkdir(thread.cwd, { recursive: true });
  } catch (error) {
    progress?.fail("create", error instanceof Error ? error.message : String(error));
    progress?.finish();
    throw error;
  }
  progress?.done("create");
  // 只在第一次创建时准备环境(复制文件、跑创建后命令);重建(目录被删)也算第一次
  if (!created) {
    progress?.skip("copy");
    progress?.skip("setup");
    progress?.finish();
    return {};
  }
  const result = await prepareWorktreeEnvironment(project, thread, progress);
  return result.ran && !result.ok ? { setupFailed: result.tail } : {};
}

export interface EnvironmentResult {
  /** 配了创建后命令并且跑了。 */
  readonly ran: boolean;
  readonly ok: boolean;
  /** 命令失败时输出的末尾。 */
  readonly tail: string;
}

/**
 * 给线程的 worktree 准备环境:先把项目设置里的 `worktreeCopy` 文件复制过去(已有的不覆盖),
 * 再跑 `worktreeSetup`。新建 worktree 时自动做一次,也能手动重跑(都不会覆盖已有的文件)。
 */
export async function prepareWorktreeEnvironment(
  project: Project,
  thread: Thread,
  /** 创建流程里已经开着的进度记录;不给(手动重跑)就自己记一份 copy + setup。 */
  existing?: WorktreeSetupProgress,
): Promise<EnvironmentResult> {
  const worktree = thread.worktree!;
  const progress = existing ?? beginWorktreeSetup(worktree.path, ["copy", "setup"]);
  try {
    if (project.worktreeCopy !== undefined && project.worktreeCopy.trim() !== "") {
      progress.start("copy");
      try {
        const { skipped } = await copyIntoWorktree(
          project.rootPath,
          thread.cwd,
          project.worktreeCopy,
        );
        if (skipped.length > 0) console.warn(`worktree copy skipped ${skipped.length} entr(ies)`);
        progress.done("copy");
      } catch (error) {
        progress.fail("copy", error instanceof Error ? error.message : String(error));
        throw error;
      }
    } else progress.skip("copy");
    if (project.worktreeSetup === undefined || project.worktreeSetup.trim() === "") {
      progress.skip("setup");
      return { ran: false, ok: true, tail: "" };
    }
    progress.start("setup");
    const result = await runWorktreeSetup({
      command: project.worktreeSetup,
      cwd: thread.cwd,
      projectRoot: project.rootPath,
      worktreeRoot: worktree.path,
      threadId: thread.id,
      onOutput: progress.output,
    });
    if (result.ok) progress.done("setup");
    else progress.fail("setup", result.tail);
    return { ran: true, ok: result.ok, tail: result.tail };
  } finally {
    progress.finish();
  }
}
