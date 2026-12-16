import type { BlameInfo, CommitDetail, CommitSummary } from "@zulv/contracts";
import { RpcError } from "../errors.ts";
import { git, gitOk } from "./git.ts";
import { safeRelativePath } from "./gitOps.ts";

const DIFF_LIMIT = 2 * 1024 * 1024;
const BLAME_LIMIT = 8 * 1024 * 1024;
const MAX_PAGE = 100;
const RS = "\x1e";
const US = "\x1f";

/** 分页的提交历史(当前分支,可限定到一个文件);多取一条判断还有没有更多。 */
export async function gitLog(
  cwd: string,
  input: { readonly limit: number; readonly skip: number; readonly path?: string | undefined },
): Promise<{ readonly commits: CommitSummary[]; readonly hasMore: boolean }> {
  const limit = Math.min(Math.max(1, input.limit), MAX_PAGE);
  const path = input.path === undefined ? [] : ["--", safeRelativePath(input.path)];
  // 没有提交的仓库:log 会报错,当作空历史
  if ((await git(["rev-parse", "--verify", "--quiet", "HEAD"], cwd)).code !== 0)
    return { commits: [], hasMore: false };
  const out = await gitOk(
    [
      "--literal-pathspecs",
      "log",
      `--format=${RS}%H${US}%h${US}%an${US}%aI${US}%D${US}%s`,
      `-n${limit + 1}`,
      `--skip=${Math.max(0, input.skip)}`,
      ...path,
    ],
    cwd,
  );
  const all = out
    .split(RS)
    .filter((record) => record.trim() !== "")
    .map((record): CommitSummary => {
      const [sha = "", shortSha = "", author = "", date = "", refs = "", subject = ""] = record
        .replace(/\n$/, "")
        .split(US);
      return {
        sha,
        shortSha,
        author,
        date,
        subject,
        refs: refs === "" ? [] : refs.split(", ").map((ref) => ref.replace(/^HEAD -> /, "")),
      };
    });
  return { commits: all.slice(0, limit), hasMore: all.length > limit };
}

const SHA = /^[0-9a-f]{7,40}$/i;

/** 一个提交的完整说明和改动(合并提交相对第一个父提交)。 */
export async function gitShow(cwd: string, sha: string): Promise<CommitDetail> {
  if (!SHA.test(sha)) throw new RpcError("invalid", "Invalid commit.");
  const message = await git(["log", "-1", "--format=%B", sha], cwd);
  if (message.code !== 0) throw new RpcError("not_found", "Unknown commit.");
  const patch = await git(
    [
      "show",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--find-renames",
      "--first-parent",
      "-m",
      "--format=",
      sha,
    ],
    cwd,
    { limit: DIFF_LIMIT },
  );
  if (patch.code !== 0 && !patch.truncated)
    throw new RpcError("rejected", "Failed to read the commit.");
  return { message: message.stdout.trim(), patch: patch.stdout, truncated: patch.truncated };
}

/** 文件每一行最后是谁、哪个提交改的(`blame --porcelain`);没提交的行 sha 是全 0。 */
export async function gitBlame(cwd: string, path: string): Promise<BlameInfo> {
  const result = await git(
    ["--literal-pathspecs", "blame", "--porcelain", "--", safeRelativePath(path)],
    cwd,
    { limit: BLAME_LIMIT },
  );
  if (result.truncated) throw new RpcError("rejected", "The file is too large to blame.");
  if (result.code !== 0)
    throw new RpcError("rejected", result.stderr.trim().slice(-500) || "git blame failed.");
  const commits: Record<string, { author: string; date: string; summary: string }> = {};
  const lines: string[] = [];
  let current = "";
  for (const line of result.stdout.split("\n")) {
    if (line.startsWith("\t")) {
      lines.push(current);
      continue;
    }
    const header = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (header !== null) {
      current = header[1]!;
      commits[current] ??= { author: "", date: "", summary: "" };
      continue;
    }
    const entry = commits[current];
    if (entry === undefined) continue;
    if (line.startsWith("author ")) entry.author = line.slice("author ".length);
    else if (line.startsWith("author-time "))
      entry.date = new Date(Number(line.slice("author-time ".length)) * 1000).toISOString();
    else if (line.startsWith("summary ")) entry.summary = line.slice("summary ".length);
  }
  return { commits, lines };
}
