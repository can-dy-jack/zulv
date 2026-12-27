import { RpcError } from "../errors.ts";
import {
  git,
  gitOk,
  GitError,
  listRemotes,
  pickRemote,
  withRepoLock,
  type GitResult,
} from "./git.ts";
import { invalidateGitStatus } from "./gitStatus.ts";

/** 联网的命令:服务器慢、仓库大时可能要几分钟。 */
const NETWORK_TIMEOUT_MS = 3 * 60 * 1000;

export type SyncAction = "fetch" | "pull" | "push";

/** 把联网命令的失败翻成人话:认证失败、被拒绝(要先拉取)、没有 upstream…… */
export function explainRemoteFailure(result: GitResult, action: SyncAction): string {
  if (result.timedOut) return `git ${action} timed out.`;
  const text = (result.stderr.trim() || result.stdout.trim()).slice(-1500);
  if (
    /Authentication failed|could not read Username|Permission denied \(publickey\)|terminal prompts disabled|Host key verification failed/i.test(
      text,
    )
  )
    return `Git could not authenticate with the remote. Set up credentials or an SSH key on the server machine.\n${text}`;
  if (/non-fast-forward|fetch first|rejected/i.test(text) && action === "push")
    return `The remote has commits you do not have. Pull first, then push again.\n${text}`;
  if (/Not possible to fast-forward|divergent branches|diverged/i.test(text) && action === "pull")
    return `The branch has diverged from its upstream, so it cannot be fast-forwarded. Merge or rebase in a terminal.\n${text}`;
  if (/no tracking information|no upstream/i.test(text))
    return `This branch has no upstream yet. Push it first.\n${text}`;
  return text || `git ${action} failed.`;
}

/**
 * 让 ssh 不等输入(没有终端可答,问了就卡到超时):默认的 ssh 加 `BatchMode=yes`。
 * 用户自己指定了怎么连 ssh 的(`GIT_SSH_COMMAND`、`GIT_SSH`、仓库或全局的 `core.sshCommand`)就不动:
 * `GIT_SSH_COMMAND` 的优先级比它们都高,盖掉的话 Windows 上配了系统 OpenSSH(用系统的 ssh-agent 服务)
 * 或 PuTTY 的 plink(Pageant)的人就认证不了。
 */
export async function batchSshEnv(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Record<string, string>> {
  if (env["GIT_SSH_COMMAND"] !== undefined || env["GIT_SSH"] !== undefined) return {};
  const configured = await git(["config", "--get", "core.sshCommand"], cwd).then(
    (result) => result.code === 0 && result.stdout.trim() !== "",
    () => false,
  );
  return configured ? {} : { GIT_SSH_COMMAND: "ssh -o BatchMode=yes" };
}

/**
 * 拉取 / 快进式拉取 / 推送当前分支。只做安全的:pull 是 `--ff-only`(分叉了就报错,不替用户合并),
 * push 从不强推;没有 upstream 的分支推送时用 `-u` 顺便建立。认证走服务端这台电脑上已有的凭据,
 * 不会弹出等输入的提示(`GIT_TERMINAL_PROMPT=0`,ssh 用 BatchMode,见 `batchSshEnv`)。
 */
export async function syncRemote(
  cwd: string,
  action: SyncAction,
  options: { readonly env?: Record<string, string> } = {},
): Promise<void> {
  await withRepoLock(cwd, async () => {
    try {
      const remotes = await listRemotes(cwd);
      if (remotes.length === 0) throw new RpcError("rejected", "This repository has no remote.");
      const env = { ...(await batchSshEnv(cwd)), ...options.env };
      const run = async (args: string[]) => {
        const result = await git(args, cwd, { env, timeoutMs: NETWORK_TIMEOUT_MS });
        if (result.code !== 0) throw new RpcError("rejected", explainRemoteFailure(result, action));
      };
      if (action === "fetch") return await run(["fetch", "--prune"]);
      const branch = (
        await gitOk(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd).catch(() => "")
      ).trim();
      if (branch === "")
        throw new RpcError("rejected", "HEAD is detached: there is no branch to sync.");
      const upstream = (
        await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], cwd)
      ).stdout.trim();
      if (action === "pull") {
        if (upstream === "")
          throw new RpcError("rejected", "This branch has no upstream yet. Push it first.");
        return await run(["pull", "--ff-only"]);
      }
      if (upstream !== "") return await run(["push"]);
      const remote = pickRemote(remotes, null);
      if (remote === null)
        throw new RpcError("rejected", "There are several remotes and none is called origin.");
      await run(["push", "-u", remote, branch]);
    } catch (error) {
      if (error instanceof GitError)
        throw new RpcError("rejected", error.stderr.trim() || error.message);
      throw error;
    } finally {
      invalidateGitStatus(cwd);
    }
  });
}
