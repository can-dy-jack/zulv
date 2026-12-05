import type { Project } from "@zulv/contracts";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { nowIso, type Db } from "./db.ts";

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
