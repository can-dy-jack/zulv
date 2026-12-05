import type { ChildProcess } from "node:child_process";

const KILL_GRACE_MS = 2000;

/**
 * 只杀自己 spawn 出来的进程组(detached 时 pid 即组 id):agent 自己起的子进程也一起结束。
 * SIGTERM 之后超时补 SIGKILL;进程已退出时不再发信号,避免 pid 被系统回收后误杀别的进程。
 */
export function killProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (pid === undefined || exited()) return;
  const send = (signal: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(signal);
      else process.kill(-pid, signal);
    } catch {
      // 进程已经不在了
    }
  };
  send("SIGTERM");
  setTimeout(() => {
    if (!exited()) send("SIGKILL");
  }, KILL_GRACE_MS).unref();
}
