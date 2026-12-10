import { spawn } from "node:child_process";

const TIMEOUT_MS = 10 * 60 * 1000;
/** 只保留输出的末尾:安装类命令的输出可能很大,失败提示只需要最后一点。 */
const TAIL_LIMIT = 2048;

export interface WorktreeSetupResult {
  readonly ok: boolean;
  /** 输出的末尾(stdout+stderr 合并);成功时为空。 */
  readonly tail: string;
}

/**
 * 在新建的 worktree 里跑一次项目的创建后命令(装依赖、拷 .env 之类)。
 * 用登录 shell(`-lc`),和终端面板同一个 shell 选取,所以 `.zshrc` 里的 PATH/nvm 可用。
 * 环境变量 `ZULV_PROJECT_ROOT` 指向项目目录、`ZULV_WORKTREE_PATH` 指向 worktree 根,
 * 方便写 `cp "$ZULV_PROJECT_ROOT/.env" .`。
 * 不流式输出:失败时把末尾写进时间线提示,成功就静默。
 */
export function runWorktreeSetup(input: {
  readonly command: string;
  readonly cwd: string;
  readonly projectRoot: string;
  /** worktree 的根目录(cwd 可能是其中的子目录,子目录项目)。 */
  readonly worktreeRoot: string;
  readonly timeoutMs?: number;
}): Promise<WorktreeSetupResult> {
  const timeoutMs = input.timeoutMs ?? TIMEOUT_MS;
  const shell = process.env.SHELL ?? "/bin/sh";
  return new Promise((resolve) => {
    const child = spawn(shell, ["-lc", input.command], {
      cwd: input.cwd,
      env: {
        ...process.env,
        ZULV_PROJECT_ROOT: input.projectRoot,
        ZULV_WORKTREE_PATH: input.worktreeRoot,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    const append = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-TAIL_LIMIT);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      output += `\n(timed out after ${Math.round(timeoutMs / 1000)}s)`;
      child.kill("SIGKILL");
    }, timeoutMs);
    timer.unref();
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, tail: error.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, tail: code === 0 ? "" : output.trim() });
    });
  });
}
