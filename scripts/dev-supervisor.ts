import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, realpathSync, watch } from "node:fs";
import { resolve } from "node:path";
import { launchSpec } from "../packages/provider-core/src/server/launch.ts";
import { taskkillTree } from "../packages/provider-core/src/server/processGroup.ts";
import { descendantPids, isAlive, onAncestorGone } from "../packages/shared/src/node/orphan.ts";

// 开发时的进程守护:文件变化就重启子进程,并保证自己和子进程不会变成孤儿。
//
// 用法(在包目录下运行):node scripts/dev-supervisor.ts [--watch EXTRA_DIR ...] -- COMMAND [ARGS...]
// 默认监听当前包的 src 以及所有 `workspace:*` 依赖的 src,--watch 只用来追加额外目录。
//
// 为什么不用 `node --watch`:它的父进程在 `vp run` 被强杀或终端被关闭后会留下来(ppid 变成 1),
// 之后每次改文件都会再把服务端拉起来、重新抢占端口。这里自己盯着父进程:父进程没了就连同子进程一起退出。

const argv = process.argv.slice(2);
const separator = argv.indexOf("--");
const own = separator === -1 ? argv : argv.slice(0, separator);
const [command, ...commandArgs] = separator === -1 ? [] : argv.slice(separator + 1);
if (command === undefined) {
  console.error("usage: dev-supervisor.ts [--watch DIR ...] -- COMMAND [ARGS...]");
  process.exit(2);
}

/** 当前包的 src,加上它(递归)依赖的所有 `workspace:*` 包的 src。 */
function workspaceSources(pkgDir: string, seen = new Set<string>()): string[] {
  if (seen.has(pkgDir)) return [];
  seen.add(pkgDir);
  const pkg = JSON.parse(readFileSync(resolve(pkgDir, "package.json"), "utf8")) as {
    dependencies?: Record<string, string>;
  };
  const deps = Object.entries(pkg.dependencies ?? {}).filter(([, v]) => v.startsWith("workspace:"));
  return [
    resolve(pkgDir, "src"),
    ...deps.flatMap(([name]) =>
      workspaceSources(realpathSync(resolve(pkgDir, "node_modules", name)), seen),
    ),
  ];
}

const extra = own.flatMap((arg, index) => (own[index - 1] === "--watch" ? [resolve(arg)] : []));
const dirs = [...new Set([...workspaceSources(process.cwd()), ...extra])].filter(existsSync);

const DEBOUNCE_MS = 150;
const KILL_AFTER_MS = 8000;

let child: ChildProcess | null = null;
let stopping = false;
let restartPending = false;
/** 子进程已退出,正在等它的后代也退出。 */
let settling = false;
let debounce: ReturnType<typeof setTimeout> | null = null;
let killTimer: ReturnType<typeof setTimeout> | null = null;

// 终端/管道被关掉后再写 stdout 会 EPIPE;这时候我们本来就在退出,别因此崩溃
process.stdout.on("error", () => {});
const log = (message: string) => console.log(`[dev] ${message}`);

// pnpm 的 node_modules/.bin/node 是个 sh 包装脚本:只杀它,真正的 node 会留下来继续占端口。
// 所以 node 一律用当前运行的这个可执行文件,并且结束子进程时连同它的全部后代一起结束。
const resolved = command === "node" ? process.execPath : command;
const windows = process.platform === "win32";
// Windows 上 `vp` 这类命令是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
const launch = launchSpec(resolved, commandArgs);
// Windows 没有能让子进程收拾后事的信号(什么信号都是直接结束):node 子进程(服务端)带一条 IPC 通道,
// 要它退出时断开通道,服务端收到 `disconnect` 就优雅退出(关掉 agent 和终端)。别的子进程只能连子孙一起结束
const viaIpc = windows && resolved === process.execPath;

/** 本次要结束的进程(子进程及其后代),在发信号前快照:子进程一退出,后代就找不到了。 */
let tracked: number[] = [];

const signalAll = (signal: NodeJS.Signals) => {
  // Windows 查不到后代(descendantPids 是空的),按父子关系连子孙一起结束
  if (windows) {
    for (const pid of tracked) void taskkillTree(pid);
    return;
  }
  for (const pid of tracked) {
    try {
      process.kill(pid, signal);
    } catch {
      // 已经退出
    }
  }
};

async function waitGone(pids: number[]): Promise<void> {
  const deadline = Date.now() + KILL_AFTER_MS;
  while (pids.some(isAlive) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
  signalAll("SIGKILL");
}

function start(): void {
  const current = spawn(launch.command, [...launch.args], {
    stdio: viaIpc ? ["inherit", "inherit", "inherit", "ipc"] : "inherit",
    ...(launch.shell === true ? { shell: true } : {}),
    windowsHide: true,
  });
  child = current;
  log(`started pid ${current.pid}`);
  current.on("exit", (code, signal) => {
    if (killTimer !== null) clearTimeout(killTimer);
    killTimer = null;
    log(`pid ${current.pid} exited (${signal ?? `code ${code}`})`);
    if (child === current) child = null;
    // 后代也退出之后才继续:否则新进程会撞上旧进程还没释放的端口
    const stragglers = tracked.filter((pid) => pid !== current.pid);
    settling = true;
    void waitGone(stragglers).then(() => {
      settling = false;
      tracked = [];
      if (stopping) return process.exit(code ?? 0);
      if (restartPending) {
        restartPending = false;
        return start();
      }
      log(`exited (${signal ?? `code ${code}`}); waiting for file changes`);
    });
  });
}

function terminate(current: ChildProcess, signal: NodeJS.Signals): void {
  if (current.pid !== undefined && tracked.length === 0)
    tracked = [current.pid, ...descendantPids(current.pid)];
  if (viaIpc && current.connected) current.disconnect();
  else signalAll(signal);
  killTimer ??= setTimeout(() => signalAll("SIGKILL"), KILL_AFTER_MS);
}

function restart(): void {
  if (stopping) return;
  const current = child;
  if (current === null && !settling) return start();
  restartPending = true;
  if (current === null) return;
  terminate(current, "SIGTERM");
}

function shutdown(signal: NodeJS.Signals): void {
  if (stopping) return;
  stopping = true;
  if (debounce !== null) clearTimeout(debounce);
  const current = child;
  if (current === null) return settling ? undefined : process.exit(0);
  terminate(current, signal);
}

for (const dir of dirs) {
  watch(dir, { recursive: true }, (_event, filename) => {
    const name = filename?.toString() ?? "";
    if (/(^|[\\/])(node_modules|dist|\.git)([\\/]|$)/.test(name) || /\.test\.tsx?$/.test(name))
      return;
    if (debounce !== null) clearTimeout(debounce);
    debounce = setTimeout(() => {
      log(`change in ${name || dir}; restarting`);
      restart();
    }, DEBOUNCE_MS);
  });
}

// 终端的 Ctrl-C 会同时发给本进程和子进程;统一转发 SIGTERM,子进程的优雅退出是幂等的。
for (const signal of ["SIGTERM", "SIGHUP"] as const) process.on(signal, () => shutdown("SIGTERM"));
process.on("SIGINT", () => {
  // 第二次 Ctrl-C:不再等优雅退出
  if (stopping) signalAll("SIGKILL");
  else shutdown("SIGTERM");
});

// 祖先进程(父进程、`vp run`、终端)没了就退出:孤儿进程会一直占着端口。
onAncestorGone(() => {
  log("a parent process is gone; shutting down");
  shutdown("SIGTERM");
});

start();
