import { killChildTree } from "@zulv/provider-core/server/processGroup";
import { spawn } from "node:child_process";
import { commandShell } from "./shell.ts";

const TIMEOUT_MS = 10 * 60 * 1000;
/** 只保留输出的末尾:安装类命令的输出可能很大,失败提示只需要最后一点。 */
const TAIL_LIMIT = 2048;

/** 按线程 id 算出的端口(30000–39999):同一个线程总是同一个,不同线程基本不重复。 */
export function worktreePort(threadId: string): number {
  let hash = 0;
  for (const char of threadId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return 30_000 + (hash % 10_000);
}

export interface WorktreeSetupResult {
  readonly ok: boolean;
  /** 输出的末尾(stdout+stderr 合并);成功时为空。 */
  readonly tail: string;
}

/**
 * 在新建的 worktree 里跑一次项目的创建后命令(装依赖、拷 .env 之类)。
 * 用登录 shell(`-lc`),和终端面板同一个 shell 选取,所以 `.zshrc` 里的 PATH/nvm 可用;
 * Windows 上没有登录 shell 这回事,整条命令交给 cmd.exe(见 shell.ts)。
 * 环境变量 `ZULV_PROJECT_ROOT` 指向项目目录、`ZULV_WORKTREE_PATH` 指向 worktree 根,
 * 方便写 `cp "$ZULV_PROJECT_ROOT/.env" .`;`ZULV_WORKTREE_ID` 是线程 id,`ZULV_PORT` 是这个 worktree 专属的端口
 * (比如 `echo PORT=$ZULV_PORT >> .env`)。删除 worktree 之前同样的方式跑项目的"删除前命令"。
 * 不流式输出:失败时把末尾写进时间线提示,成功就静默。
 */
export function runWorktreeSetup(input: {
  readonly command: string;
  readonly cwd: string;
  readonly projectRoot: string;
  /** worktree 的根目录(cwd 可能是其中的子目录,子目录项目)。 */
  readonly worktreeRoot: string;
  /** 线程 id:给命令一个稳定的端口(`ZULV_PORT`),每个 worktree 不同,免得几个 dev server 抢同一个。 */
  readonly threadId?: string;
  readonly timeoutMs?: number;
  /** 每收到一段输出就调用一次,参数是输出的末尾(界面显示创建进度用)。 */
  readonly onOutput?: (tail: string) => void;
}): Promise<WorktreeSetupResult> {
  const timeoutMs = input.timeoutMs ?? TIMEOUT_MS;
  // POSIX 用登录 shell 跑(`.zshrc` 里的 nvm 之类可用),Windows 交给 cmd.exe(见 shell.ts)
  const shell = commandShell(input.command);
  return new Promise((resolve) => {
    const child = spawn(shell.command, [...shell.args], {
      cwd: input.cwd,
      env: {
        ...process.env,
        ZULV_PROJECT_ROOT: input.projectRoot,
        ZULV_WORKTREE_PATH: input.worktreeRoot,
        ...(input.threadId === undefined
          ? {}
          : { ZULV_WORKTREE_ID: input.threadId, ZULV_PORT: String(worktreePort(input.threadId)) }),
      },
      ...(shell.shell === true ? { shell: true } : {}),
      stdio: ["ignore", "pipe", "pipe"],
      // Windows:没有这个,cmd.exe 会在桌面上开一个空的控制台窗口,命令跑多久就挂多久
      windowsHide: true,
    });
    let output = "";
    const append = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-TAIL_LIMIT);
      input.onOutput?.(output.trim());
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    const timer = setTimeout(() => {
      output += `\n(timed out after ${Math.round(timeoutMs / 1000)}s)`;
      // Windows 上命令跑在 cmd.exe 里:只杀 cmd.exe 的话 npm install 之类会留下来,要连子孙一起结束
      killChildTree(child, "SIGKILL");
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
