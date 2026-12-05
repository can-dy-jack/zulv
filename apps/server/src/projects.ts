import { isScratchProject, SCRATCH_PROJECT_ID, type Project, type Thread } from "@zulv/contracts";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, realpathSync, statSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename } from "node:path";
import { nowIso, type Db } from "./db.ts";
import { messageText, ref } from "./messages.ts";
import { ensureWorktree } from "./worktree.ts";

interface ProjectRow {
  project_id: string;
  name: string;
  root_path: string;
  is_git: number;
}

const toProject = (row: ProjectRow): Project => ({
  id: row.project_id,
  name: row.name,
  rootPath: row.root_path,
  isGit: row.is_git === 1,
});

export function listProjects(db: Db): Project[] {
  return (
    db
      .prepare("SELECT * FROM projects ORDER BY created_at, project_id")
      .all() as unknown as ProjectRow[]
  ).map(toProject);
}

export function getProject(db: Db, projectId: string): Project | null {
  const row = db.prepare("SELECT * FROM projects WHERE project_id = ?").get(projectId) as
    | ProjectRow
    | undefined;
  return row === undefined ? null : toProject(row);
}

function isGitWorkTree(cwd: string): boolean {
  try {
    return (
      execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
        cwd,
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim() === "true"
    );
  } catch {
    return false;
  }
}

/** 添加本地目录为项目;同一目录重复添加返回已有项目。 */
export function addProject(db: Db, path: string): Project {
  let rootPath: string;
  try {
    rootPath = realpathSync(path);
    if (!statSync(rootPath).isDirectory()) throw new Error("not a directory");
  } catch {
    throw new Error(`Not a directory: ${path}`);
  }
  const existing = db.prepare("SELECT * FROM projects WHERE root_path = ?").get(rootPath) as
    | ProjectRow
    | undefined;
  if (existing !== undefined) return toProject(existing);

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

/** 线程的 cwd 是惰性创建的(worktree、scratch 子目录):agent 或终端用它之前先确保它存在。 */
export async function ensureThreadCwd(db: Db, thread: Thread): Promise<void> {
  if (thread.worktree !== undefined) {
    const project = getProject(db, thread.projectId);
    if (project === null) throw new Error(messageText(ref("project.missing")));
    await ensureWorktree(project.rootPath, thread.worktree);
  } else if (isScratchProject({ id: thread.projectId })) {
    await mkdir(thread.cwd, { recursive: true });
  }
}
