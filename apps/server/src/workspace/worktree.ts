import { defaultWorktreeBranch, type ThreadWorktree } from "@zulv/contracts";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { restoreWorkspace } from "./checkpoint.ts";
import { git as runGit, refExists } from "./git.ts";
import { runWorktreeSetup } from "./worktreeSetup.ts";

/** worktree 的操作会检出整棵树,大仓库里可能很慢。 */
const WORKTREE_TIMEOUT_MS = 5 * 60 * 1000;

async function git(args: ReadonlyArray<string>, cwd: string): Promise<string> {
  const result = await runGit(args, cwd, { timeoutMs: WORKTREE_TIMEOUT_MS });
  if (result.code === 0) return result.stdout;
  throw new Error(
    result.timedOut ? "git timed out" : result.stderr.trim() || `git ${args[0]} failed`,
  );
}

/**
 * worktree 从项目 HEAD 切出时的起点,存在仓库的隐藏 ref 里(和检查点 ref 同一约定),
 * 整分支 diff 拿它当对比基准。删除线程时随分支一起清掉。
 */
export const worktreeBaseRef = (threadId: string) => `refs/ade/worktree-base/${threadId}`;

/**
 * 线程的 worktree 的起点 ref。目录名就是创建它的线程的 id,几个线程共用一个 worktree 时,
 * 后来的线程要认创建者的那条 ref,所以按目录名找,而不是按自己的线程 id。
 */
export const worktreeBaseRefOf = (worktree: Pick<ThreadWorktree, "path">) =>
  worktreeBaseRef(basename(worktree.path));

/**
 * 分支线程的起点:`checkpoint` 是源线程分支点那一轮结束时的检查点(提交,父提交是当时的 HEAD)。
 * 新分支从那个 HEAD 切出,再把检查点里的文件铺进工作区(作为未提交的改动);
 * `baseRef` 是源线程的 worktree base ref,有就沿用它当整分支 diff 的基准。
 */
export interface WorktreeStart {
  readonly checkpoint: string;
  readonly baseRef?: string | undefined;
}

// 同一路径的并发创建共用一次操作:agent 的 provider-turn.start 和终端的 openTerminal 会
// 同时触发;没有互斥的话,检出中途 .git 已经存在,后到的调用会以为已经建好。
const inFlight = new Map<string, Promise<{ created: boolean }>>();

/**
 * 确保线程的 worktree 存在;已经存在就什么也不做。第一次运行时才创建(惰性),
 * 所以 thread.create 保持纯粹,重复创建、重启后重建都是幂等的。
 * 新分支从项目当前的 HEAD 切出(起点记在 worktreeBaseRef);分支已存在(worktree 被删过)就直接用它。
 * 注意:worktree 里只有已提交的文件,被 .gitignore 的东西(node_modules、.env 等)不会带过去。
 * 返回 created 表示这次是第一次创建(调用方可以据此跑创建后脚本)。
 */
export function ensureWorktree(
  repo: string,
  _threadId: string,
  worktree: ThreadWorktree,
  start?: WorktreeStart,
): Promise<{ created: boolean }> {
  const existing = inFlight.get(worktree.path);
  if (existing !== undefined) return existing;
  const task = createWorktree(repo, worktree, start).finally(() => inFlight.delete(worktree.path));
  inFlight.set(worktree.path, task);
  return task;
}

async function createWorktree(
  repo: string,
  worktree: ThreadWorktree,
  start: WorktreeStart | undefined,
): Promise<{ created: boolean }> {
  if (existsSync(join(worktree.path, ".git"))) return { created: false };
  // 目录名是创建它的线程的 id:共用 worktree 的线程重建时也沿用它的 ref 和默认分支名
  const owner = basename(worktree.path);
  await mkdir(dirname(worktree.path), { recursive: true });
  // 目录被手动删掉但 git 里还登记着:先清掉登记,否则 add 会报"已登记"
  await git(["worktree", "prune"], repo);
  // 显式判断分支是否存在,而不是解析 git 的报错文案(文案随系统语言变化)
  if (await refExists(repo, `refs/heads/${worktree.branch}`)) {
    // 用户起的分支名必须是新分支:否则丢弃 worktree 时会把别人的分支一起删掉。
    // 只有这个线程自己的 worktree 被删后重建(留着 base ref)才沿用已有的分支
    if (
      worktree.branch !== defaultWorktreeBranch(owner) &&
      !(await refExists(repo, worktreeBaseRef(owner)))
    )
      throw new Error(`The branch "${worktree.branch}" already exists. Pick a new branch name.`);
    await git(["worktree", "add", worktree.path, worktree.branch], repo);
    return { created: false };
  }
  if (start !== undefined && (await refExists(repo, start.checkpoint))) {
    // 检查点在没有提交的仓库里拍的就没有父提交:退回 HEAD
    const head = (
      await git(["rev-parse", "--verify", "--quiet", `${start.checkpoint}^`], repo).catch(
        () => "HEAD",
      )
    ).trim();
    const base =
      start.baseRef !== undefined && (await refExists(repo, start.baseRef))
        ? (await git(["rev-parse", start.baseRef], repo)).trim()
        : head;
    await git(["worktree", "add", "-b", worktree.branch, worktree.path, head], repo);
    await git(["update-ref", worktreeBaseRef(owner), base], repo);
    await restoreWorkspace(worktree.path, start.checkpoint);
    return { created: true };
  }
  const startPoint =
    worktree.baseBranch === undefined ? "HEAD" : await resolveBaseCommit(repo, worktree.baseBranch);
  await git(
    ["worktree", "add", "--no-track", "-b", worktree.branch, worktree.path, startPoint],
    repo,
  );
  await git(["update-ref", worktreeBaseRef(owner), startPoint], repo);
  return { created: true };
}

/** 本地分支或远端分支(`origin/main`)当前指向的提交;找不到就抛错(在创建 worktree 时才发现,run 会失败并提示)。 */
export async function resolveBaseCommit(repo: string, baseBranch: string): Promise<string> {
  for (const ref of [`refs/heads/${baseBranch}`, `refs/remotes/${baseBranch}`]) {
    const result = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repo);
    if (result.code === 0) return result.stdout.trim();
  }
  throw new Error(`The base branch "${baseBranch}" was not found.`);
}

export interface WorktreeInfo {
  readonly exists: boolean;
  readonly changedFiles: number;
  readonly commitsAhead: number;
}

/**
 * 丢弃 worktree 之前给用户看的信息:有多少未提交的文件、丢弃分支会丢掉多少提交。
 * commitsAhead 比的是所有其他分支和远端(不含这个分支自己),与项目当前在哪个分支无关。
 */
export async function worktreeInfo(repo: string, worktree: ThreadWorktree): Promise<WorktreeInfo> {
  const exists = existsSync(join(worktree.path, ".git"));
  const changedFiles = exists
    ? (await git(["status", "--porcelain"], worktree.path)).split("\n").filter((l) => l !== "")
        .length
    : 0;
  const commitsAhead = await git(
    [
      "rev-list",
      "--count",
      worktree.branch,
      "--not",
      `--exclude=${worktree.branch}`,
      "--branches",
      "--remotes",
    ],
    repo,
  )
    .then((out) => Number(out.trim()) || 0)
    .catch(() => 0); // 分支已经不存在
  return { exists, changedFiles, commitsAhead };
}

/**
 * 删除线程的 worktree 目录、分支和 base ref(未合并的改动会丢失,调用方要先让用户确认)。
 * 幂等:目录或分支已经不在了就跳过。只处理 `root` 之内的目录,即使库里的路径被改坏也不会删到别处。
 */
export async function removeWorktree(
  repo: string,
  threadId: string,
  worktree: ThreadWorktree,
  root: string,
  options: { readonly teardown?: string | undefined } = {},
): Promise<void> {
  const target = resolve(worktree.path);
  if (!target.startsWith(resolve(root) + sep))
    throw new Error(`Refusing to remove a worktree outside ${root}: ${worktree.path}`);
  // 删之前的清理命令(停 dev server 之类):尽力而为,失败只记日志,不挡住删除
  if (options.teardown !== undefined && options.teardown.trim() !== "" && existsSync(target)) {
    const result = await runWorktreeSetup({
      command: options.teardown,
      cwd: target,
      projectRoot: repo,
      worktreeRoot: target,
      threadId,
      timeoutMs: 2 * 60 * 1000,
    });
    if (!result.ok) console.warn(`worktree teardown failed: ${result.tail.slice(-300)}`);
  }
  if (existsSync(target)) {
    const removed = await runGit(["worktree", "remove", "--force", target], repo, {
      timeoutMs: WORKTREE_TIMEOUT_MS,
    });
    // Windows 上进程的当前目录、打开着的文件删不掉:刚关掉的 agent 和终端可能还没完全退出,
    // git 删到一半就报错(它的登记那时已经删了,再跑一次只会说"不是 worktree")。
    // 剩下的目录自己删(只会在 root 之内,上面查过),删不掉就隔一会儿再试,还不行就报错
    if (existsSync(target))
      await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(
        (error: unknown) => {
          throw new Error(
            `Could not remove the worktree ${target}: ${removed.stderr.trim() || (error instanceof Error ? error.message : String(error))}`,
          );
        },
      );
  }
  await git(["worktree", "prune"], repo);
  if (await refExists(repo, `refs/heads/${worktree.branch}`))
    await git(["branch", "-D", worktree.branch], repo);
  await git(["update-ref", "-d", worktreeBaseRef(basename(target))], repo).catch(() => {});
}

/** worktree 目录里当前检出的分支(用户可以自己起分支名,不能再从线程 id 推);读不出来(分离 HEAD、目录坏了)返回 null。 */
export async function worktreeBranch(path: string): Promise<string | null> {
  const result = await runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], path).catch(
    () => null,
  );
  const name = result?.stdout.trim() ?? "";
  return result?.code === 0 && name !== "" ? name : null;
}
