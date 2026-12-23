import { spawn, type ChildProcess } from "node:child_process";

const KILL_GRACE_MS = 2000;

/**
 * 只杀自己 spawn 出来的进程组(detached 时 pid 即组 id):agent 自己起的子进程也一起结束。
 * SIGTERM 之后超时补 SIGKILL;进程已退出时不再发信号,避免 pid 被系统回收后误杀别的进程。
 */
export function killProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (pid === undefined || exited()) return;
  // Windows 没有进程组信号:`child.kill()` 只结束它自己,agent 起的 MCP 服务器之类会留下来占端口。
  // taskkill /T 按父子关系连子孙一起杀,/F 不给它们挂起的机会(Windows 上没有优雅退出的信号可用)。
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      }).once("error", () => {});
    } catch {
      // taskkill 起不来(极少数精简镜像)时退回到只杀自己
      try {
        child.kill();
      } catch {
        // 进程已经不在了
      }
    }
    return;
  }
  const send = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      // 进程已经不在了
    }
  };
  send("SIGTERM");
  setTimeout(() => {
    if (!exited()) send("SIGKILL");
  }, KILL_GRACE_MS).unref();
}
