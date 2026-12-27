import { spawn, type ChildProcess } from "node:child_process";

const KILL_GRACE_MS = 2000;

const hasExited = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/**
 * Windows:`taskkill /T /F` 按父子关系连子孙一起结束(Windows 没有进程组信号,`child.kill()` 只结束它自己)。
 * /F 不给它们挂起的机会(Windows 上没有优雅退出的信号可用)。
 * taskkill 跑完时 resolve `true`;起不来(极少数精简镜像)时 resolve `false`,从不 reject。
 */
export function taskkillTree(pid: number): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.once("error", () => resolve(false));
      killer.once("exit", () => resolve(true));
    } catch {
      resolve(false);
    }
  });
}

/** Windows 上连子孙一起结束;taskkill 起不来时退回到只结束它自己。 */
function killTreeOnWindows(child: ChildProcess, pid: number): void {
  void taskkillTree(pid).then((ran) => {
    if (ran || hasExited(child)) return;
    try {
      child.kill();
    } catch {
      // 进程已经不在了
    }
  });
}

/**
 * 只杀自己 spawn 出来的进程组(detached 时 pid 即组 id):agent 自己起的子进程也一起结束。
 * SIGTERM 之后超时补 SIGKILL;进程已退出时不再发信号,避免 pid 被系统回收后误杀别的进程。
 * Windows 没有进程组(spawn 时也不 detached):agent 起的 MCP 服务器之类会留下来占端口,所以用 taskkill 连子孙一起结束。
 */
export function killProcessGroup(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined || hasExited(child)) return;
  if (process.platform === "win32") return killTreeOnWindows(child, pid);
  const send = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      // 进程已经不在了
    }
  };
  send("SIGTERM");
  setTimeout(() => {
    if (!hasExited(child)) send("SIGKILL");
  }, KILL_GRACE_MS).unref();
}

/**
 * 结束一个没有 detached 的子进程(探测用的 CLI、一问一答的工具)。macOS / Linux 上就是 `child.kill(signal)`。
 * Windows 上 npm 装的命令是 `.cmd` 垫片,经 cmd.exe 起(见 launch.ts 的 `launchSpec`):`child.kill()` 只结束 cmd.exe,
 * 真正的程序是它的子进程,会留下来一直等 stdin。所以 Windows 上连子孙一起结束。
 */
export function killChildTree(child: ChildProcess, signal: NodeJS.Signals = "SIGTERM"): void {
  const pid = child.pid;
  if (pid === undefined || hasExited(child)) return;
  if (process.platform === "win32") return killTreeOnWindows(child, pid);
  try {
    child.kill(signal);
  } catch {
    // 进程已经不在了
  }
}
