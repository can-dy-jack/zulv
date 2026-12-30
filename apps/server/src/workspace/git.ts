import { taskkillTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";

const DEFAULT_TIMEOUT_MS = 30_000;

export interface GitResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly truncated: boolean;
  readonly timedOut: boolean;
}

export interface GitOptions {
  readonly env?: Record<string, string>;
  /** stdout 超过它就截断并结束子进程。 */
  readonly limit?: number;
  /** 超时就杀掉子进程,结果的 `timedOut` 为 true。默认 30 秒。 */
  readonly timeoutMs?: number;
  /** 写进标准输入的内容(`git apply -` 读补丁用);不给就不接标准输入。 */
  readonly input?: string;
  /** `command` 是 provider-core 的 `launchSpec` 拼好的一整行(Windows 的 `.cmd`),要经 shell 起。 */
  readonly shell?: boolean;
}

export class GitError extends Error {
  readonly args: ReadonlyArray<string>;
  readonly code: number | null;
  readonly stderr: string;

  constructor(args: ReadonlyArray<string>, code: number | null, stderr: string) {
    super(`git ${args.join(" ")} failed: ${stderr.trim()}`);
    this.name = "GitError";
    this.args = args;
    this.code = code;
    this.stderr = stderr;
  }
}

/**
 * 所有 git 调用的统一入口:参数走数组、不经 shell;不让 git 在终端里等输入(`GIT_TERMINAL_PROMPT=0`);
 * 输出固定成 C 语言环境,解析和错误文案不随系统语言变。
 */
export const git = (
  args: ReadonlyArray<string>,
  cwd: string,
  options: GitOptions = {},
): Promise<GitResult> => run("git", args, cwd, options);

/** 同一套跑法给 `gh` 之类的命令行工具用(命令不存在时 reject,`error.code === "ENOENT"`)。 */
export function run(
  command: string,
  args: ReadonlyArray<string>,
  cwd: string,
  options: GitOptions = {},
): Promise<GitResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args], {
      ...(options.shell === true ? { shell: true } : {}),
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...options.env },
      stdio: ["pipe", "pipe", "pipe"],
      // 自成进程组:超时、截断时连 git 起的子进程(钩子、ssh)一起杀,不然它们攥着管道不放
      detached: process.platform !== "win32",
      // Windows:桌面版的服务端没有控制台,不加这个每跑一次 git 都会闪一个黑色的控制台窗口
      windowsHide: true,
    });
    // Windows 没有进程组:`child.kill()` 只结束 git 自己,钩子、ssh 还攥着管道(结果永远等不到 close),
    // 所以用 taskkill 按父子关系连子孙一起收。
    const kill = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      if (process.platform === "win32") {
        void taskkillTree(child.pid);
        return;
      }
      try {
        process.kill(-child.pid, signal);
      } catch {
        // 已经退出
      }
    };
    // 没有输入也立刻关掉标准输入(等于 ignore:git 读到 EOF);子进程提前退出时写入会报 EPIPE,结果以退出码为准
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
    const limit = options.limit ?? Number.POSITIVE_INFINITY;
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      kill("SIGKILL");
    }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    timer.unref();
    child.stdout.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const room = limit - size;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, room));
        size = limit;
        truncated = true;
        kill("SIGTERM");
      } else {
        chunks.push(chunk);
        size += chunk.length;
      }
    });
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(chunks).toString("utf8"),
        stderr: Buffer.concat(errors).toString("utf8"),
        truncated,
        timedOut,
      });
    });
  });
}

/** 成功返回 stdout,失败抛 `GitError`。 */
export async function gitOk(
  args: ReadonlyArray<string>,
  cwd: string,
  options: GitOptions = {},
): Promise<string> {
  const result = await git(args, cwd, options);
  if (result.code !== 0)
    throw new GitError(args, result.code, result.timedOut ? "timed out" : result.stderr);
  return result.stdout;
}

export async function refExists(cwd: string, ref: string): Promise<boolean> {
  return (await git(["rev-parse", "--verify", "--quiet", ref], cwd)).code === 0;
}

export async function isGitRepo(cwd: string): Promise<boolean> {
  const result = await git(["rev-parse", "--is-inside-work-tree"], cwd).catch(() => null);
  return result?.stdout.trim() === "true";
}

const locks = new Map<string, Promise<unknown>>();

/**
 * 同一个目录上的写操作(暂存、提交、丢弃……)排队一个个做,免得互相抢 index.lock。
 * 前一个失败不影响后一个。读操作不用排。
 */
export function withRepoLock<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  const tail = next.catch(() => {});
  locks.set(key, tail);
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key);
  });
  return next;
}

/**
 * 推送、拉取用哪个远端:分支的 upstream 所在的远端;没有 upstream 时用 `origin`,
 * 没有 origin 但只有一个远端就用它;其余(没有远端、有好几个又没 origin)返回 null。
 */
export function pickRemote(remotes: ReadonlyArray<string>, upstream: string | null): string | null {
  if (upstream !== null) {
    const owner = remotes
      .filter((remote) => upstream.startsWith(`${remote}/`))
      .sort((a, b) => b.length - a.length)[0];
    if (owner !== undefined) return owner;
  }
  if (remotes.includes("origin")) return "origin";
  return remotes.length === 1 ? remotes[0]! : null;
}

export async function listRemotes(cwd: string): Promise<string[]> {
  const result = await git(["remote"], cwd);
  return result.code === 0 ? result.stdout.split("\n").filter((line) => line !== "") : [];
}
