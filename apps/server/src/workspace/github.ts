import type { PullRequestInfo, PullRequestState } from "@zulv/contracts";
import { RpcError } from "../errors.ts";
import { git, listRemotes, pickRemote, run, type GitResult } from "./git.ts";
import { syncRemote } from "./gitRemote.ts";
import { getGitStatus } from "./gitStatus.ts";

const GH_TIMEOUT_MS = 30_000;
const GH_ENV = {
  GH_PROMPT_DISABLED: "1",
  GH_NO_UPDATE_NOTIFIER: "1",
  GH_SPINNER_DISABLED: "1",
  NO_COLOR: "1",
  CLICOLOR: "0",
};
const MAX_TITLE_CHARS = 256;
const MAX_BODY_CHARS = 60_000;

export interface GhOptions {
  /** 测试里用来换掉 PATH,指向假的 `gh`。 */
  readonly env?: Record<string, string>;
}

/** 跑 `gh`;命令不存在返回 null。 */
async function gh(
  args: ReadonlyArray<string>,
  cwd: string,
  options: GhOptions,
  timeoutMs = GH_TIMEOUT_MS,
): Promise<GitResult | null> {
  try {
    return await run("gh", args, cwd, { env: { ...GH_ENV, ...options.env }, timeoutMs });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/** 检查项汇总:成功 / 失败 / 还在跑;没有任何检查项返回 null。 */
export function summarizeChecks(rollup: unknown): PullRequestInfo["checks"] {
  if (!Array.isArray(rollup) || rollup.length === 0) return null;
  let passing = 0;
  let failing = 0;
  let pending = 0;
  for (const item of rollup as Array<Record<string, unknown>>) {
    // CheckRun 有 status + conclusion,StatusContext 只有 state
    const raw = item["conclusion"] || item["state"];
    const verdict = (typeof raw === "string" ? raw : "").toUpperCase();
    if (["SUCCESS", "NEUTRAL", "SKIPPED"].includes(verdict)) passing += 1;
    else if (
      ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "ERROR", "STARTUP_FAILURE"].includes(
        verdict,
      )
    )
      failing += 1;
    else pending += 1;
  }
  return { passing, failing, pending };
}

export function parsePullRequest(stdout: string): PullRequestInfo | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof raw["number"] !== "number" || typeof raw["url"] !== "string") return null;
  const state = String(raw["state"]).toUpperCase();
  return {
    number: raw["number"],
    url: raw["url"],
    title: typeof raw["title"] === "string" ? raw["title"] : "",
    state: state === "MERGED" || state === "CLOSED" ? state : "OPEN",
    isDraft: raw["isDraft"] === true,
    base: typeof raw["baseRefName"] === "string" ? raw["baseRefName"] : "",
    checks: summarizeChecks(raw["statusCheckRollup"]),
  };
}

/** 远端的默认分支(PR 默认的目标):读 `refs/remotes/<remote>/HEAD`,没有就看有没有 main / master。 */
export async function defaultBaseBranch(cwd: string): Promise<string | null> {
  const remote = pickRemote(await listRemotes(cwd), null);
  if (remote === null) return null;
  const head = await git(
    ["symbolic-ref", "--quiet", "--short", `refs/remotes/${remote}/HEAD`],
    cwd,
  );
  const name = head.stdout.trim();
  if (head.code === 0 && name.startsWith(`${remote}/`)) return name.slice(remote.length + 1);
  for (const candidate of ["main", "master"])
    if (
      (await git(["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${candidate}`], cwd))
        .code === 0
    )
      return candidate;
  return null;
}

/** 当前分支的 PR(没有就是 null)和 `gh` 能不能用;只看,不改任何东西。 */
export async function getPullRequestState(
  cwd: string,
  options: GhOptions = {},
): Promise<PullRequestState> {
  const defaultBase = await defaultBaseBranch(cwd);
  const result = await gh(
    ["pr", "view", "--json", "number,url,title,state,isDraft,baseRefName,statusCheckRollup"],
    cwd,
    options,
  );
  if (result === null) return { gh: "missing", pr: null, defaultBase };
  if (result.code === 0) return { gh: "ready", pr: parsePullRequest(result.stdout), defaultBase };
  const text = `${result.stderr}\n${result.stdout}`;
  if (/no pull requests? found/i.test(text)) return { gh: "ready", pr: null, defaultBase };
  if (/gh auth login|not logged in|authentication required|GH_TOKEN/i.test(text))
    return { gh: "unauthenticated", pr: null, defaultBase };
  if (/known GitHub host|none of the git remotes|no git remotes/i.test(text))
    return { gh: "unsupported", pr: null, defaultBase };
  throw new RpcError("rejected", text.trim().slice(-1000) || "gh pr view failed.");
}

/**
 * 推送当前分支(还没推过或有没推的提交时),再用 `gh pr create` 开一个 PR,返回它的地址。
 * 标题、正文、分支名都是数组参数,不经 shell。
 */
export async function createPullRequest(
  cwd: string,
  input: {
    readonly title: string;
    readonly body: string;
    readonly base?: string | undefined;
    readonly draft: boolean;
  },
  options: GhOptions = {},
): Promise<{ readonly url: string }> {
  const title = input.title.trim();
  if (title === "") throw new RpcError("invalid", "The pull request title is empty.");
  if (title.length > MAX_TITLE_CHARS || input.body.length > MAX_BODY_CHARS)
    throw new RpcError("invalid", "The pull request text is too long.");
  if (input.base !== undefined && !/^[\w./][\w./-]{0,199}$/.test(input.base))
    throw new RpcError("invalid", "Invalid base branch.");
  const status = await getGitStatus(cwd);
  if (status.branch === null)
    throw new RpcError("rejected", "HEAD is detached: there is no branch.");
  if (status.upstream === null || (status.ahead ?? 0) > 0)
    await syncRemote(cwd, "push", options.env === undefined ? {} : { env: options.env });
  const args = [
    "pr",
    "create",
    "--title",
    title,
    "--body",
    input.body,
    ...(input.base === undefined ? [] : ["--base", input.base]),
    ...(input.draft ? ["--draft"] : []),
  ];
  const result = await gh(args, cwd, options, 2 * 60_000);
  if (result === null) throw new RpcError("rejected", "The GitHub CLI (gh) is not installed.");
  const output = `${result.stdout}\n${result.stderr}`;
  const url = /https:\/\/\S+\/pull\/\d+/.exec(output)?.[0];
  if (result.code !== 0 && url === undefined)
    throw new RpcError("rejected", output.trim().slice(-1500) || "gh pr create failed.");
  if (url === undefined)
    throw new RpcError("rejected", "gh did not print the pull request address.");
  return { url };
}
