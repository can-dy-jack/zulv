import type { Run } from "@zulv/contracts";
import { spawn } from "node:child_process";
import type { Bus } from "../orchestration/bus.ts";

/** 等审批的回合最多让电脑保持唤醒这么久:没人理的审批不该让机器整夜不睡。 */
export const KEEP_AWAKE_WAITING_LIMIT_MS = 30 * 60 * 1000;
/** 最后一个回合结束后再等这么久才放开,连着发消息时不反复开关。 */
export const KEEP_AWAKE_RELEASE_DELAY_MS = 60 * 1000;

/**
 * 现在要不要保持唤醒:有回合在开始或运行中就要;等审批的从进入等待算起 `limitMs` 内要。
 * `recheckAt`:只靠等审批的回合撑着时,到这个时刻要再判断一次(没有新事件也会过期)。
 */
export function keepAwakeDecision(
  runs: ReadonlyArray<Pick<Run, "id" | "status">>,
  waitingSince: ReadonlyMap<string, number>,
  nowMs: number,
  limitMs = KEEP_AWAKE_WAITING_LIMIT_MS,
): { readonly awake: boolean; readonly recheckAt: number | null } {
  if (runs.some((run) => run.status === "starting" || run.status === "running"))
    return { awake: true, recheckAt: null };
  const deadlines = runs
    .filter((run) => run.status === "waiting")
    .map((run) => (waitingSince.get(run.id) ?? nowMs) + limitMs)
    .filter((deadline) => deadline > nowMs);
  return deadlines.length === 0
    ? { awake: false, recheckAt: null }
    : { awake: true, recheckAt: Math.min(...deadlines) };
}

/** 拿住一次"不许闲置睡眠";返回放开的函数。拿的东西意外没了(进程被杀)调 `onLost`。 */
export type KeepAwakeHold = (onLost: () => void) => () => void;

/**
 * macOS:`caffeinate -i` 阻止闲置睡眠(屏幕照常熄灭、锁屏),`-w` 让它在服务端退出时跟着退出,
 * 服务端崩了也不会留下一直阻止睡眠的进程。
 */
export const caffeinateHold: KeepAwakeHold = (onLost) => {
  let released = false;
  let lost = false;
  const child = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], {
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  const gone = (reason: string) => {
    if (released || lost) return;
    lost = true;
    console.warn(`keep-awake: caffeinate ${reason}`);
    onLost();
  };
  child.once("error", (error) => gone(`failed: ${error.message}`));
  child.once("exit", (code, signal) => gone(`exited (${signal ?? `code ${code}`})`));
  return () => {
    released = true;
    child.kill();
  };
};

/**
 * Windows 上等同 `caffeinate -i -w <pid>` 的 PowerShell 脚本:`SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`
 * 只阻止闲置睡眠(屏幕照常熄灭、锁屏),这个状态跟着设置它的线程,进程一退出就自动撤销;
 * `Wait-Process` 让它在服务端退出时跟着退出。纯函数,方便测试。
 */
export function windowsKeepAwakeScript(serverPid: number): string {
  return [
    `$api = Add-Type -PassThru -Name Power -Namespace ZulvKeepAwake -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'`,
    // 0x80000001 = ES_CONTINUOUS | ES_SYSTEM_REQUIRED;返回 0 是没设上
    `if ($api::SetThreadExecutionState([uint32]2147483649) -eq 0) { exit 2 }`,
    `Wait-Process -Id ${Math.trunc(serverPid)} -ErrorAction SilentlyContinue`,
  ].join("\n");
}

/** Windows:常驻一个隐藏的 PowerShell 拿着"不许闲置睡眠";放开就结束它。脚本用 `-EncodedCommand` 传,不经过引号转义。 */
export const windowsAwakeHold: KeepAwakeHold = (onLost) => {
  let released = false;
  let lost = false;
  const encoded = Buffer.from(windowsKeepAwakeScript(process.pid), "utf16le").toString("base64");
  const child = spawn(
    "powershell.exe",
    [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      encoded,
    ],
    { stdio: "ignore", windowsHide: true },
  );
  child.unref();
  const gone = (reason: string) => {
    if (released || lost) return;
    lost = true;
    console.warn(`keep-awake: powershell ${reason}`);
    onLost();
  };
  child.once("error", (error) => gone(`failed: ${error.message}`));
  child.once("exit", (code, signal) => gone(`exited (${signal ?? `code ${code}`})`));
  return () => {
    released = true;
    child.kill();
  };
};

export interface KeepAwakeOptions {
  /** 没结束的 run(`listActiveRuns`)。 */
  readonly activeRuns: () => ReadonlyArray<Pick<Run, "id" | "status">>;
  readonly bus: Pick<Bus, "on">;
  /** 设置里的开关;每次判断都读。 */
  readonly enabled: () => boolean;
  readonly hold: KeepAwakeHold;
  readonly now?: () => number;
  readonly waitingLimitMs?: number;
  readonly releaseDelayMs?: number;
}

export interface KeepAwake {
  /** 设置变了:立刻重新判断。 */
  refresh(): void;
  stop(): void;
}

/** 有回合在跑时阻止电脑闲置睡眠:跟着 run 的事件重新判断,最后一个回合结束后延迟放开。 */
export function startKeepAwake(options: KeepAwakeOptions): KeepAwake {
  const { hold } = options;
  const now = options.now ?? Date.now;
  const releaseDelayMs = options.releaseDelayMs ?? KEEP_AWAKE_RELEASE_DELAY_MS;
  const waitingSince = new Map<string, number>();
  let release: (() => void) | null = null;
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  let recheckTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const clearReleaseTimer = () => {
    if (releaseTimer !== null) clearTimeout(releaseTimer);
    releaseTimer = null;
  };
  const letGo = () => {
    clearReleaseTimer();
    release?.();
    release = null;
  };

  const evaluate = () => {
    if (stopped) return;
    const runs = options.activeRuns();
    const at = now();
    const waiting = new Set(runs.filter((run) => run.status === "waiting").map((run) => run.id));
    for (const id of waitingSince.keys()) if (!waiting.has(id)) waitingSince.delete(id);
    for (const id of waiting) if (!waitingSince.has(id)) waitingSince.set(id, at);

    const { awake, recheckAt } = keepAwakeDecision(runs, waitingSince, at, options.waitingLimitMs);
    if (recheckTimer !== null) clearTimeout(recheckTimer);
    recheckTimer = null;
    if (recheckAt !== null) {
      recheckTimer = setTimeout(evaluate, recheckAt - at);
      recheckTimer.unref?.();
    }

    if (!options.enabled()) return letGo();
    if (awake) {
      clearReleaseTimer();
      release ??= hold(() => (release = null));
    } else if (release !== null && releaseTimer === null) {
      releaseTimer = setTimeout(letGo, releaseDelayMs);
      releaseTimer.unref?.();
    }
  };

  const off = options.bus.on("*", ({ event }) => {
    if (event.type.startsWith("run.") || event.type === "thread.deleted") evaluate();
  });
  evaluate();

  return {
    refresh: evaluate,
    stop() {
      stopped = true;
      off();
      if (recheckTimer !== null) clearTimeout(recheckTimer);
      letGo();
    },
  };
}
