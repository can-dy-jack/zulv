import { execFile, type ChildProcess, type ExecFileException } from "node:child_process";
import { launchSpec } from "./launch.ts";
import { killChildTree } from "./processGroup.ts";

export interface ExecCommandOptions {
  readonly cwd?: string;
  /** 子进程的完整环境(也用来在 PATH 里找命令);不给就是 `process.env`。 */
  readonly env?: NodeJS.ProcessEnv;
  /** 超时就结束它(连子孙一起),回调里的 `error.killed` 为 true。 */
  readonly timeout?: number;
  readonly maxBuffer?: number;
  readonly signal?: AbortSignal;
}

export type ExecCommandCallback = (
  error: ExecFileException | null,
  stdout: string,
  stderr: string,
) => void;

/**
 * 跑一个一问一答的 CLI(`--version`、`auth status`、`api …`),等它结束拿输出。和 `execFile` 一样,只是:
 * - 命令按 `launchSpec` 起:Windows 上裸名先按 PATH + PATHEXT 解析,`.cmd` 垫片经 cmd.exe;
 * - 一律 `windowsHide`(桌面版的服务端没有控制台,不藏的话每跑一次都闪一个控制台窗口);
 * - Windows 上经 cmd.exe 起的,超时时连子孙一起结束:`execFile` 自己的超时只结束 cmd.exe,
 *   真正的程序留下来攥着输出管道,回调就一直等不到。
 */
export function execCommand(
  command: string,
  args: ReadonlyArray<string>,
  options: ExecCommandOptions,
  callback: ExecCommandCallback,
): ChildProcess {
  const env = options.env ?? process.env;
  const launch = launchSpec(command, args, { env });
  const ownTimeout =
    launch.shell === true &&
    process.platform === "win32" &&
    options.timeout !== undefined &&
    options.timeout > 0;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const child = execFile(
    launch.command,
    [...launch.args],
    {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      env,
      ...(options.maxBuffer === undefined ? {} : { maxBuffer: options.maxBuffer }),
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.timeout === undefined || ownTimeout ? {} : { timeout: options.timeout }),
      ...(launch.shell === true ? { shell: true } : {}),
      encoding: "utf8",
      windowsHide: true,
    },
    (error, stdout, stderr) => {
      if (timer !== undefined) clearTimeout(timer);
      // 和 execFile 自己超时时一样:调用方靠 `killed` 认出超时
      if (error !== null && timedOut) error.killed = true;
      callback(error, stdout, stderr);
    },
  );
  if (ownTimeout)
    timer = setTimeout(() => {
      timedOut = true;
      killChildTree(child);
    }, options.timeout);
  return child;
}
