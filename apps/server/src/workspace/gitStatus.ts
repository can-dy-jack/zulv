import type { GitChangeKind, GitFileStatus, GitOperation, GitStatus } from "@zulv/contracts";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { git, gitOk, listRemotes, pickRemote } from "./git.ts";

/** `files` 最多给这么多条(`counts` 仍是全量),免得巨大的未跟踪目录撑爆响应。 */
const MAX_FILES = 2000;

const CHANGE: Record<string, GitChangeKind> = {
  M: "modified",
  A: "added",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "typechange",
};

const change = (code: string | undefined): GitChangeKind | null =>
  code === undefined ? null : (CHANGE[code] ?? null);

/** 整个工作目录都是未跟踪的时候,git 只报它自己(`pkg/`),去掉前缀后是空的,写成 `.`。 */
const stripPrefix = (path: string, prefix: string) =>
  prefix !== "" && path.startsWith(prefix) ? path.slice(prefix.length) || "." : path;

const OPERATIONS: ReadonlyArray<readonly [GitOperation, string]> = [
  ["rebase", "rebase-merge"],
  ["rebase", "rebase-apply"],
  ["merge", "MERGE_HEAD"],
  ["cherry-pick", "CHERRY_PICK_HEAD"],
  ["revert", "REVERT_HEAD"],
];

function detectOperation(gitDir: string): GitOperation | null {
  for (const [operation, name] of OPERATIONS) if (existsSync(join(gitDir, name))) return operation;
  return null;
}

interface Parsed {
  readonly oid: string | null;
  readonly branch: string | null;
  readonly upstream: string | null;
  readonly ahead: number | null;
  readonly behind: number | null;
  readonly files: GitFileStatus[];
  readonly counts: GitStatus["counts"];
  readonly truncated: boolean;
}

/** 解析 `git status --porcelain=v2 --branch -z`。路径相对仓库根,`prefix` 是项目目录在仓库里的前缀。 */
export function parseStatus(output: string, prefix: string): Parsed {
  const fields = output.split("\0");
  let oid: string | null = null;
  let branch: string | null = null;
  let upstream: string | null = null;
  let ahead: number | null = null;
  let behind: number | null = null;
  const files: GitFileStatus[] = [];
  const counts = { staged: 0, unstaged: 0, untracked: 0, conflicted: 0 };
  let truncated = false;
  const push = (file: GitFileStatus) => {
    if (file.staged !== null) counts.staged += 1;
    if (file.unstaged === "untracked") counts.untracked += 1;
    else if (file.unstaged === "conflicted") counts.conflicted += 1;
    else if (file.unstaged !== null) counts.unstaged += 1;
    if (files.length < MAX_FILES) files.push(file);
    else truncated = true;
  };
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    if (field.startsWith("# branch.oid ")) {
      const value = field.slice("# branch.oid ".length);
      oid = value === "(initial)" ? null : value;
    } else if (field.startsWith("# branch.head ")) {
      const value = field.slice("# branch.head ".length);
      branch = value === "(detached)" ? null : value;
    } else if (field.startsWith("# branch.upstream ")) {
      upstream = field.slice("# branch.upstream ".length);
    } else if (field.startsWith("# branch.ab ")) {
      const match = /^\+(\d+) -(\d+)$/.exec(field.slice("# branch.ab ".length));
      if (match !== null) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    } else if (field.startsWith("1 ")) {
      // 1 XY sub mH mI mW hH hI path
      const parts = field.split(" ");
      const xy = parts[1] ?? "..";
      push({
        path: stripPrefix(parts.slice(8).join(" "), prefix),
        staged: change(xy[0]),
        unstaged: change(xy[1]),
      });
    } else if (field.startsWith("2 ")) {
      // 2 XY sub mH mI mW hH hI Xscore path \0 origPath
      const parts = field.split(" ");
      const xy = parts[1] ?? "..";
      const origPath = fields[index + 1] ?? "";
      index += 1;
      push({
        path: stripPrefix(parts.slice(9).join(" "), prefix),
        origPath: stripPrefix(origPath, prefix),
        staged: change(xy[0]),
        unstaged: change(xy[1]),
      });
    } else if (field.startsWith("u ")) {
      // u XY sub m1 m2 m3 mW h1 h2 h3 path
      const parts = field.split(" ");
      push({
        path: stripPrefix(parts.slice(10).join(" "), prefix),
        staged: null,
        unstaged: "conflicted",
      });
    } else if (field.startsWith("? ")) {
      push({ path: stripPrefix(field.slice(2), prefix), staged: null, unstaged: "untracked" });
    }
  }
  return { oid, branch, upstream, ahead, behind, files, counts, truncated };
}

/** 本地分支或远端分支(`origin/main`)的完整 ref 名;都不存在返回 null。 */
export async function resolveBranchRef(cwd: string, name: string): Promise<string | null> {
  for (const ref of [`refs/heads/${name}`, `refs/remotes/${name}`])
    if ((await git(["rev-parse", "--verify", "--quiet", ref], cwd)).code === 0) return ref;
  return null;
}

/**
 * `cwd`(仓库或子目录)的 Git 状态,不动仓库:`--no-optional-locks` 不抢 index.lock,不 fetch,
 * ahead/behind 只反映本地已知的 upstream。文件只算 `cwd` 这棵子树,分支和 upstream 是整个仓库的。
 * `base` 是 worktree 创建时记下的起点,给了就算分支比它多几个提交。
 */
export async function getGitStatus(
  cwd: string,
  options: { readonly base?: string | undefined; readonly baseBranch?: string | undefined } = {},
): Promise<GitStatus> {
  const [dirs, status, remotes] = await Promise.all([
    gitOk(["rev-parse", "--absolute-git-dir", "--show-prefix"], cwd),
    gitOk(
      [
        "--no-optional-locks",
        "status",
        "--porcelain=v2",
        "--branch",
        "--untracked-files=normal",
        "-z",
        "--",
        ".",
      ],
      cwd,
    ),
    listRemotes(cwd),
  ]);
  const [gitDir = "", prefix = ""] = dirs.split("\n");
  const parsed = parseStatus(status, prefix);
  let baseAhead: number | null = null;
  let baseBehind: number | null = null;
  if (parsed.oid !== null) {
    // 有基准分支就和它的当前位置比(合并之后领先数归零);读不到它(被删了)或没选过就退回创建时记的起点
    const baseRef =
      options.baseBranch === undefined ? null : await resolveBranchRef(cwd, options.baseBranch);
    const count = async (range: string) => {
      const result = await git(["rev-list", "--count", range], cwd);
      return result.code === 0 ? Number(result.stdout.trim()) || 0 : null;
    };
    if (baseRef !== null) {
      baseAhead = await count(`${baseRef}..HEAD`);
      baseBehind = await count(`HEAD..${baseRef}`);
    } else if (options.base !== undefined) baseAhead = await count(`${options.base}..HEAD`);
  }
  return {
    branch: parsed.branch,
    detached: parsed.branch === null && parsed.oid !== null,
    head: parsed.oid === null ? null : parsed.oid.slice(0, 7),
    upstream: parsed.upstream,
    remote: pickRemote(remotes, parsed.upstream),
    ahead: parsed.ahead,
    behind: parsed.behind,
    baseAhead,
    base: options.baseBranch ?? null,
    baseBehind,
    files: parsed.files,
    counts: parsed.counts,
    operation: detectOperation(gitDir),
    truncated: parsed.truncated,
  };
}

const SHARE_TTL_MS = 1000;
const shared = new Map<
  string,
  { readonly at: number; readonly result: Promise<GitStatus | null> }
>();

/**
 * 给 RPC 用:读不出来(不是仓库、git 出错)是 null;同一目录的并发请求和 1 秒内的重复请求共用一次结果,
 * 多个客户端、多次聚焦刷新不会叠出一堆 git 进程。
 */
export function getSharedGitStatus(
  cwd: string,
  options: { readonly base?: string | undefined; readonly baseBranch?: string | undefined } = {},
): Promise<GitStatus | null> {
  const key = `${cwd}\0${options.base ?? ""}\0${options.baseBranch ?? ""}`;
  const cached = shared.get(key);
  if (cached !== undefined && Date.now() - cached.at < SHARE_TTL_MS) return cached.result;
  const result = getGitStatus(cwd, options).catch((error: unknown) => {
    console.warn(`git status failed: ${error instanceof Error ? error.message : "unknown error"}`);
    return null;
  });
  shared.set(key, { at: Date.now(), result });
  // 只留最近的一批目录,免得常驻进程里越攒越多
  if (shared.size > 64) shared.delete(shared.keys().next().value!);
  return result;
}

/** 写操作之后丢掉这个目录的共享结果,下一次请求重新读。 */
export function invalidateGitStatus(cwd: string): void {
  for (const key of shared.keys()) if (key.startsWith(`${cwd}\0`)) shared.delete(key);
}
