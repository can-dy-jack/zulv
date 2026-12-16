import type { ThreadPort } from "@zulv/contracts";
import { execFile } from "node:child_process";
import { readFile, readdir, readlink } from "node:fs/promises";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * 线程里检测到的本机服务(内置浏览器的"检测到的服务"):
 * 线程所有终端的 shell 和 agent 进程,连同它们的全部子孙进程,在监听哪些 TCP 端口
 * (macOS 用 lsof,Linux 读 /proc;Windows 查不到进程树),再加上终端输出里出现过、眼下确实有人在监听的
 * `http://localhost:端口/路径`(三个平台都能用,还能拿到路径)。
 * 只在有订阅时轮询。解析都是纯函数(有测试),外部命令和文件读取可以注入。
 */

export const PORT_POLL_MS = 3000;
const COMMAND_TIMEOUT_MS = 5000;

export interface ListeningSocket {
  readonly pid: number | null;
  readonly process: string | null;
  readonly host: string;
  readonly port: number;
}

export interface OutputUrl {
  readonly url: string;
  readonly host: string;
  readonly port: number;
}

const validPort = (port: number) => Number.isInteger(port) && port > 0 && port <= 65535;

/** `host:port`(IPv6 写成 `[::1]:port`)拆开;认不出返回 null。 */
function splitHostPort(name: string): { host: string; port: number } | null {
  const match = /^(.*):(\d+)$/.exec(name.trim());
  if (match === null) return null;
  const port = Number(match[2]);
  if (!validPort(port)) return null;
  return { host: match[1]!.replace(/^\[|\]$/g, ""), port };
}

/** `lsof -nP -iTCP -sTCP:LISTEN -Fpcn` 的输出:`p<pid>`、`c<命令>`、`f<fd>`、`n<地址>` 各占一行。 */
export function parseLsof(output: string): ListeningSocket[] {
  const sockets: ListeningSocket[] = [];
  let pid: number | null = null;
  let command: string | null = null;
  for (const line of output.split("\n")) {
    const field = line[0];
    const value = line.slice(1).trim();
    if (field === "p") {
      pid = Number(value);
      command = null;
    } else if (field === "c") command = value;
    else if (field === "n") {
      // 监听的 socket 只有本地地址;有 `->` 的是连接,不要
      if (value.includes("->")) continue;
      const address = splitHostPort(value);
      if (address !== null && pid !== null && Number.isInteger(pid))
        sockets.push({ pid, process: command, ...address });
    }
  }
  return sockets;
}

/** /proc/net/tcp 里的地址:IPv4 是 8 位十六进制(小端),IPv6 是 4 个 32 位小端字。 */
function procAddress(hex: string): string {
  const bytes = (word: string) => word.match(/../g)!.reverse();
  if (hex.length === 8)
    return bytes(hex)
      .map((byte) => parseInt(byte, 16))
      .join(".");
  const words = hex.match(/.{8}/g) ?? [];
  const flat = words.flatMap(bytes).join("");
  const groups = flat.match(/.{4}/g)!.map((group) => group.replace(/^0+(?=.)/, ""));
  try {
    return new URL(`http://[${groups.join(":")}]/`).hostname.replace(/^\[|\]$/g, "");
  } catch {
    return groups.join(":");
  }
}

/** /proc/net/tcp、tcp6 里 LISTEN(状态 0A)的行:socket inode → 地址。 */
export function parseProcNetTcp(
  content: string,
): Array<{ inode: string; host: string; port: number }> {
  const result: Array<{ inode: string; host: string; port: number }> = [];
  for (const line of content.split("\n").slice(1)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length < 10 || columns[3] !== "0A") continue;
    const [addressHex, portHex] = columns[1]!.split(":");
    if (addressHex === undefined || portHex === undefined) continue;
    const port = parseInt(portHex, 16);
    if (!validPort(port)) continue;
    result.push({ inode: columns[9]!, host: procAddress(addressHex), port });
  }
  return result;
}

/** Windows `netstat -ano` 里 LISTENING 的 TCP 行。 */
export function parseNetstat(output: string): ListeningSocket[] {
  const sockets: ListeningSocket[] = [];
  for (const line of output.split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns[0] !== "TCP" || columns[3] !== "LISTENING") continue;
    const address = splitHostPort(columns[1] ?? "");
    const pid = Number(columns[4]);
    if (address !== null)
      sockets.push({ pid: Number.isInteger(pid) ? pid : null, process: null, ...address });
  }
  return sockets;
}

/** `ps -A -o pid=,ppid=` → 父进程 → 子进程们。 */
export function parsePsTree(output: string): Map<number, number[]> {
  const children = new Map<number, number[]>();
  for (const line of output.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);
    if (
      pid === undefined ||
      ppid === undefined ||
      !Number.isInteger(pid) ||
      !Number.isInteger(ppid)
    )
      continue;
    const list = children.get(ppid) ?? [];
    list.push(pid);
    children.set(ppid, list);
  }
  return children;
}

/** 这些进程连同全部子孙进程。 */
export function descendants(
  tree: ReadonlyMap<number, ReadonlyArray<number>>,
  roots: Iterable<number>,
): Set<number> {
  const seen = new Set<number>();
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.pop()!;
    if (seen.has(pid)) continue;
    seen.add(pid);
    queue.push(...(tree.get(pid) ?? []));
  }
  return seen;
}

const ANSI =
  // oxlint-disable-next-line no-control-regex
  /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const LOCAL_URL =
  /\bhttps?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]|[a-z0-9-]+\.localhost):(\d{2,5})(\/[^\s"'`<>\\]*)?/gi;

/** 终端输出里的本机地址(去掉颜色控制符;同一个端口以最后出现的为准)。`0.0.0.0`、`[::]` 换成 localhost。 */
export function urlsInOutput(text: string): OutputUrl[] {
  const byPort = new Map<number, OutputUrl>();
  const plain = text.replace(ANSI, "");
  for (const match of plain.matchAll(LOCAL_URL)) {
    const port = Number(match[2]);
    if (!validPort(port)) continue;
    const rawHost = match[1]!.toLowerCase();
    const host = rawHost === "0.0.0.0" || rawHost === "[::]" ? "localhost" : rawHost;
    const path = (match[3] ?? "/").replace(/[.,;:!?)\]}'"]+$/, "") || "/";
    const scheme = match[0].toLowerCase().startsWith("https") ? "https" : "http";
    byPort.delete(port);
    byPort.set(port, {
      url: `${scheme}://${host}:${port}${path}`,
      host: rawHost.replace(/^\[|\]$/g, ""),
      port,
    });
  }
  return [...byPort.values()];
}

const LOOPBACK_OR_ANY = new Set([
  "*",
  "0.0.0.0",
  "::",
  "127.0.0.1",
  "::1",
  "localhost",
  "::ffff:127.0.0.1",
]);

/** 打开监听在这个地址上的服务用的主机名:回环和"所有地址"一律写 localhost,别的(局域网 IP)原样。 */
export function urlHost(host: string): string {
  if (LOOPBACK_OR_ANY.has(host) || host.startsWith("127.")) return "localhost";
  return host.includes(":") ? `[${host}]` : host;
}

/**
 * 合成线程的服务列表(按端口排):线程进程监听的端口(同一端口的 IPv4/IPv6 只留一条),
 * 加上终端输出里的地址——`listening` 是这台机器上所有在监听的端口,null 表示查不到(那就都信)。
 * `firstSeen` 记着每个端口第一次出现的时间,这里会补上新的、删掉消失的。
 */
export function mergePorts(input: {
  readonly sockets: ReadonlyArray<ListeningSocket>;
  readonly outputUrls: ReadonlyArray<OutputUrl>;
  readonly listening: ReadonlySet<number> | null;
  readonly firstSeen: Map<number, number>;
  readonly now: number;
}): ThreadPort[] {
  const urls = new Map(input.outputUrls.map((entry) => [entry.port, entry]));
  const byPort = new Map<number, ThreadPort>();
  const seenAt = (port: number) => {
    const at = input.firstSeen.get(port) ?? input.now;
    input.firstSeen.set(port, at);
    return at;
  };
  for (const socket of input.sockets) {
    const previous = byPort.get(socket.port);
    // 同一个端口有好几条(IPv4 + IPv6):优先回环/所有地址那条
    if (previous !== undefined && urlHost(previous.host) === "localhost") continue;
    byPort.set(socket.port, {
      port: socket.port,
      host: socket.host,
      pid: socket.pid,
      process: socket.process,
      url: urls.get(socket.port)?.url ?? `http://${urlHost(socket.host)}:${socket.port}/`,
      firstSeenAt: seenAt(socket.port),
    });
  }
  for (const entry of input.outputUrls) {
    if (byPort.has(entry.port)) continue;
    if (input.listening !== null && !input.listening.has(entry.port)) continue;
    byPort.set(entry.port, {
      port: entry.port,
      host: entry.host,
      pid: null,
      process: null,
      url: entry.url,
      firstSeenAt: seenAt(entry.port),
    });
  }
  for (const port of input.firstSeen.keys()) if (!byPort.has(port)) input.firstSeen.delete(port);
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

export interface PortWatcherDeps {
  /** 线程里活着的终端:shell pid 和最近输出。 */
  readonly terminals: (threadId: string) => ReadonlyArray<{ pid: number; output: string }>;
  /** 线程的 agent 进程 pid;没有会话是 null。它自己监听的端口(agent 内部的服务)不算,只算它的子孙进程。 */
  readonly agentPid: (threadId: string) => number | null;
  readonly platform?: NodeJS.Platform;
  readonly pollMs?: number;
  /** 跑外部命令,返回 stdout;命令不存在或出错就 reject。 */
  readonly run?: (command: string, args: ReadonlyArray<string>) => Promise<string>;
  readonly readText?: (path: string) => Promise<string>;
  readonly listDir?: (path: string) => Promise<string[]>;
  readonly readLink?: (path: string) => Promise<string>;
  readonly now?: () => number;
}

interface Snapshot {
  /** 这台机器上所有在监听的 socket;查不到是 null。 */
  readonly sockets: ReadonlyArray<ListeningSocket> | null;
  readonly tree: ReadonlyMap<number, ReadonlyArray<number>> | null;
}

const defaultRun = async (command: string, args: ReadonlyArray<string>) =>
  (
    await execFileAsync(command, [...args], {
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 8 * 1024 * 1024,
    })
  ).stdout;

export function createPortWatcher(deps: PortWatcherDeps) {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? defaultRun;
  const readText = deps.readText ?? ((path: string) => readFile(path, "utf8"));
  const listDir = deps.listDir ?? ((path: string) => readdir(path));
  const readLink = deps.readLink ?? ((path: string) => readlink(path));
  const now = deps.now ?? Date.now;
  const subscribers = new Map<string, Set<(ports: ThreadPort[]) => void>>();
  const last = new Map<
    string,
    { json: string; ports: ThreadPort[]; firstSeen: Map<number, number> }
  >();
  let timer: ReturnType<typeof setInterval> | null = null;
  let scanning: Promise<void> | null = null;
  /** 查的过程中又来了新订阅:查完再查一次,别让它等一整个周期。 */
  let again = false;

  async function processTree(): Promise<Map<number, number[]> | null> {
    if (platform === "win32") return null;
    try {
      return parsePsTree(await run("ps", ["-A", "-o", "pid=,ppid="]));
    } catch {
      return null;
    }
  }

  /** Linux:/proc/net/tcp{,6} 拿到所有在监听的 socket(inode),再从各进程的 fd 对回 pid。 */
  async function linuxSockets(pids: ReadonlySet<number>): Promise<ListeningSocket[] | null> {
    const tables = await Promise.all(
      ["/proc/net/tcp", "/proc/net/tcp6"].map((path) =>
        readText(path).then(parseProcNetTcp, () => []),
      ),
    );
    const listening = tables.flat();
    const byInode = new Map(listening.map((entry) => [entry.inode, entry]));
    const owned = new Map<string, { pid: number; process: string | null }>();
    await Promise.all(
      [...pids].map(async (pid) => {
        let fds: string[];
        try {
          fds = await listDir(`/proc/${pid}/fd`);
        } catch {
          return;
        }
        const name = await readText(`/proc/${pid}/comm`).then(
          (text) => text.trim(),
          () => null,
        );
        await Promise.all(
          fds.map(async (fd) => {
            const target = await readLink(`/proc/${pid}/fd/${fd}`).catch(() => "");
            const inode = /^socket:\[(\d+)\]$/.exec(target)?.[1];
            if (inode !== undefined && byInode.has(inode)) owned.set(inode, { pid, process: name });
          }),
        );
      }),
    );
    return listening.map((entry) => ({
      pid: owned.get(entry.inode)?.pid ?? null,
      process: owned.get(entry.inode)?.process ?? null,
      host: entry.host,
      port: entry.port,
    }));
  }

  async function snapshot(pids: ReadonlySet<number>, tree: Snapshot["tree"]): Promise<Snapshot> {
    try {
      if (platform === "darwin")
        return {
          tree,
          // 没有任何监听时 lsof 以 1 退出、输出为空
          sockets: parseLsof(
            await run("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-Fpcn"]).catch((error: unknown) => {
              const stdout = (error as { stdout?: unknown }).stdout;
              if ((error as { code?: unknown }).code === 1 && typeof stdout === "string")
                return stdout;
              throw error;
            }),
          ),
        };
      if (platform === "linux") return { tree, sockets: await linuxSockets(pids) };
      if (platform === "win32")
        return { tree, sockets: parseNetstat(await run("netstat", ["-ano", "-p", "TCP"])) };
    } catch {
      // 命令不存在、超时:只靠终端输出
    }
    return { tree, sockets: null };
  }

  /** 查这些线程的服务列表(`firstSeenOf` 给每个线程记首次出现时间的表)。 */
  async function compute(
    threadIds: ReadonlyArray<string>,
    firstSeenOf: (threadId: string) => Map<number, number>,
  ): Promise<Map<string, ThreadPort[]>> {
    const tree = await processTree();
    const plans = threadIds.map((threadId) => {
      const terminals = deps.terminals(threadId);
      const agent = deps.agentPid(threadId);
      const roots = [
        ...terminals.map((terminal) => terminal.pid),
        ...(agent === null ? [] : [agent]),
      ];
      const pids = tree === null ? new Set(roots) : descendants(tree, roots);
      if (agent !== null) pids.delete(agent);
      return { threadId, terminals, pids };
    });
    const allPids = new Set(plans.flatMap((plan) => [...plan.pids]));
    const { sockets } = await snapshot(allPids, tree);
    const listening = sockets === null ? null : new Set(sockets.map((socket) => socket.port));
    const result = new Map<string, ThreadPort[]>();
    for (const plan of plans)
      result.set(
        plan.threadId,
        mergePorts({
          sockets: (sockets ?? []).filter(
            (socket) => socket.pid !== null && plan.pids.has(socket.pid),
          ),
          outputUrls: plan.terminals.flatMap((terminal) => urlsInOutput(terminal.output)),
          listening,
          firstSeen: firstSeenOf(plan.threadId),
          now: now(),
        }),
      );
    return result;
  }

  async function scan(): Promise<void> {
    const threadIds = [...subscribers.keys()];
    if (threadIds.length === 0) return;
    const firstSeen = new Map(
      threadIds.map((threadId) => [threadId, last.get(threadId)?.firstSeen ?? new Map()]),
    );
    const results = await compute(threadIds, (threadId) => firstSeen.get(threadId)!);
    for (const [threadId, ports] of results) {
      const listeners = subscribers.get(threadId);
      if (listeners === undefined) continue;
      const previous = last.get(threadId);
      const json = JSON.stringify(ports);
      if (previous?.json === json) continue;
      last.set(threadId, { json, ports, firstSeen: firstSeen.get(threadId)! });
      for (const listener of listeners) listener(ports);
    }
  }

  const tick = (): Promise<void> => {
    if (scanning !== null) {
      again = true;
      return scanning;
    }
    scanning = scan()
      .catch((error: unknown) => console.error("port scan failed", error))
      .finally(() => {
        scanning = null;
        if (again) {
          again = false;
          void tick();
        }
      });
    return scanning;
  };

  return {
    /** 订阅线程的服务列表:第一次查完推一份(有缓存马上推缓存),之后变了才推。返回取消函数。 */
    subscribe(threadId: string, send: (ports: ThreadPort[]) => void): () => void {
      const listeners = subscribers.get(threadId) ?? new Set();
      listeners.add(send);
      subscribers.set(threadId, listeners);
      // 有缓存(同一线程已有别的订阅)先推缓存;否则等第一次查完再推(空列表也推,界面才知道"查过了,没有")
      const cached = last.get(threadId);
      if (cached !== undefined) send(cached.ports);
      if (timer === null) {
        timer = setInterval(() => void tick(), deps.pollMs ?? PORT_POLL_MS);
        timer.unref();
      }
      void tick();
      return () => {
        listeners.delete(send);
        if (listeners.size > 0) return;
        subscribers.delete(threadId);
        last.delete(threadId);
        if (subscribers.size === 0 && timer !== null) {
          clearInterval(timer);
          timer = null;
        }
      };
    },
    /** 查一次这个线程眼下的服务(给 agent 的 `browser_list_ports`);有订阅时直接用最近一份。 */
    async list(threadId: string): Promise<ThreadPort[]> {
      const cached = last.get(threadId);
      if (cached !== undefined && subscribers.has(threadId)) return cached.ports;
      const firstSeen = new Map<number, number>();
      return (await compute([threadId], () => firstSeen)).get(threadId) ?? [];
    },
    /** 立刻查一次,等到连同补查都查完(测试用)。 */
    async scan(): Promise<void> {
      await tick();
      while (scanning !== null) await scanning;
    },
    close(): void {
      subscribers.clear();
      last.clear();
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}

export type PortWatcher = ReturnType<typeof createPortWatcher>;
