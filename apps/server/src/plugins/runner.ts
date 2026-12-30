import { spawn } from "node:child_process";
import { join } from "node:path";
import { expandPlaceholders } from "@zulv/plugins";
import { killProcessGroup } from "@zulv/provider-core/server/processGroup";
import { launchSpec } from "@zulv/provider-core/server/launch";

// hook 运行器(规范 §7.3.3):每次调用起一个新进程,不经 shell,工作目录是插件根,环境里有
// PLUGIN_ROOT / PLUGIN_DATA,标准输入写一个 JSON 后关闭。退出码非 0、超时、输出太大都算失败,不产生决定。

/** 一个要跑的处理器。 */
export interface HookInvocation {
  readonly plugin: string;
  readonly root: string;
  readonly data: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export interface HookProcessResult {
  readonly ok: boolean;
  /** 退出码 0 时的标准输出。 */
  readonly stdout: string;
  /** 失败的原因(英文,记进运行记录)。 */
  readonly error?: string;
  readonly ms: number;
}

export const DEFAULT_HOOK_TIMEOUT_MS = 60_000;
export const MAX_HOOK_OUTPUT = 1024 * 1024;
const STDERR_TAIL = 2000;

/** 起一个处理器进程,等它结束或超时。不抛错:起不来也算失败。 */
export function runHookProcess(
  hook: HookInvocation,
  input: unknown,
  options: { readonly timeoutMs?: number; readonly env?: NodeJS.ProcessEnv } = {},
): Promise<HookProcessResult> {
  const started = Date.now();
  const done = (ok: boolean, stdout: string, error?: string): HookProcessResult => ({
    ok,
    stdout,
    ms: Date.now() - started,
    ...(error === undefined ? {} : { error }),
  });
  const command = hook.command.startsWith("./") ? join(hook.root, hook.command) : hook.command;
  const env = { ...(options.env ?? process.env), PLUGIN_ROOT: hook.root, PLUGIN_DATA: hook.data };
  const spec = launchSpec(
    command,
    hook.args.map((arg) => expandPlaceholders(arg, { root: hook.root, data: hook.data })),
    { env },
  );
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(spec.command, [...spec.args], {
        ...(spec.shell === true ? { shell: true } : {}),
        cwd: hook.root,
        env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
      });
    } catch (error) {
      resolve(done(false, "", `could not start: ${(error as Error).message}`));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let failure: string | undefined;
    const timer = setTimeout(() => {
      failure = `timed out after ${Math.round((options.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS) / 1000)}s`;
      killProcessGroup(child);
    }, options.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_HOOK_OUTPUT) {
        if (failure === undefined) failure = "printed more than 1 MB";
        killProcessGroup(child);
        return;
      }
      chunks.push(chunk);
    });
    // 标准错误只留个尾巴,但一直读:不读满了管道会卡住处理器
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-STDERR_TAIL);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(`${JSON.stringify(input)}\n`);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve(done(false, "", `could not start: ${error.message}`));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (failure !== undefined) return resolve(done(false, "", failure));
      if (code !== 0) {
        const tail = stderr.trim().split("\n").slice(-3).join(" ");
        return resolve(
          done(
            false,
            "",
            `exited with ${code ?? signal ?? "unknown"}${tail === "" ? "" : `: ${tail}`}`,
          ),
        );
      }
      resolve(done(true, Buffer.concat(chunks).toString("utf8")));
    });
  });
}
