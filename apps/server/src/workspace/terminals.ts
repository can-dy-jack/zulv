import {
  DEFAULT_TERMINAL_ID,
  MAX_TERMINALS_PER_THREAD,
  type TerminalInfo,
  type TerminalStreamItem,
} from "@zulv/contracts";
import * as pty from "@lydell/node-pty";
import { basename } from "node:path";
import { interactiveShell } from "./shell.ts";

const DEFAULT_MAX_BUFFER = 256 * 1024;
const FLUSH_MS = 16;
const KILL_AFTER_MS = 2000;
/** 多久看一次各终端的前台进程(给标签页显示正在跑的命令名)。 */
const ACTIVITY_POLL_MS = 1000;
const MAX_LABEL = 128;
/**
 * 预填命令前等终端就绪:客户端报过实际大小(先打字后改大小,shell 重画会留下半行残影),
 * 并且输出安静了 `READY_QUIET_MS`;等不到最多 `READY_TIMEOUT_MS`。
 */
const READY_POLL_MS = 50;
const READY_QUIET_MS = 300;
const READY_TIMEOUT_MS = 5000;
/** 这些在前台就当作"空闲的 shell":标签页显示"终端 N"。 */
const SHELLS = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "dash",
  "ksh",
  "mksh",
  "tcsh",
  "csh",
  "nu",
  "xonsh",
  "elvish",
  "pwsh",
  "powershell",
  "powershell.exe",
  "pwsh.exe",
  "cmd.exe",
  "login",
]);

/**
 * pty 前台进程的名字 → 标签页标题:shell 自己(或登录 shell 的 `-zsh` 写法)在前台时是 null。
 * 纯函数,方便测试。
 */
export function foregroundLabel(process: string | undefined, shell: string): string | null {
  if (process === undefined) return null;
  const name = basename(process.trim()).replace(/^-/, "");
  if (name === "" || SHELLS.has(name) || name === basename(shell)) return null;
  return name.slice(0, MAX_LABEL);
}

export interface TerminalsOptions {
  /** 每个终端在服务端保留的最近输出(字符数);重连、刷新页面时靠它还原屏幕。 */
  readonly maxBuffer?: number;
  /** 默认用 `$SHELL`,没有就 `/bin/sh`。 */
  readonly shell?: string;
  readonly shellArgs?: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
}

type Exited = { exitCode: number | null; signal: number | null };

interface Terminal {
  readonly terminalId: string;
  readonly pty: pty.IPty;
  readonly shell: string;
  /** 前台在跑的命令名;shell 自己在前台时为 null。 */
  label: string | null;
  readonly pid: number;
  cols: number;
  rows: number;
  /** 客户端报过一次实际大小了。 */
  sized: boolean;
  exited: Exited | null;
  /** 最近输出,分块存放,超过两倍上限时才从前面裁。 */
  chunks: string[];
  length: number;
  /** chunks 里第一个字符的偏移;`baseOffset + length` 是已产生的字符总数。 */
  baseOffset: number;
  /** 等待合并发送的输出(每 16ms 一批)。 */
  pending: string;
  pendingFrom: number;
  timer: ReturnType<typeof setTimeout> | null;
  readonly listeners: Set<(item: TerminalStreamItem) => void>;
}

/**
 * 每个线程可以有多个 pty 终端(按 terminalId 区分),由服务端拥有:断开浏览器、刷新页面都不会结束它,
 * 重连时从偏移续传。输出走独立的流,不进事件表。
 * 下面的方法里 `terminalId` 不传就是 `DEFAULT_TERMINAL_ID`(只有一个终端时的旧用法)。
 */
export function createTerminals(options: TerminalsOptions = {}) {
  const maxBuffer = options.maxBuffer ?? DEFAULT_MAX_BUFFER;
  /** 线程 → (终端 id → 终端)。 */
  const threads = new Map<string, Map<string, Terminal>>();
  const find = (threadId: string, terminalId = DEFAULT_TERMINAL_ID) =>
    threads.get(threadId)?.get(terminalId);
  const all = () => [...threads.values()].flatMap((map) => [...map.values()]);
  const infoOf = (terminal: Terminal): TerminalInfo => ({
    terminalId: terminal.terminalId,
    label: terminal.label,
    pid: terminal.pid,
    cols: terminal.cols,
    rows: terminal.rows,
    exited: terminal.exited,
  });

  const emit = (terminal: Terminal, item: TerminalStreamItem) => {
    for (const listener of [...terminal.listeners]) {
      try {
        listener(item);
      } catch (error) {
        console.error("terminal listener failed", error);
      }
    }
  };

  const flush = (terminal: Terminal) => {
    if (terminal.timer !== null) clearTimeout(terminal.timer);
    terminal.timer = null;
    if (terminal.pending === "") return;
    const data = terminal.pending;
    const offset = terminal.pendingFrom;
    terminal.pending = "";
    emit(terminal, { kind: "output", offset, data });
  };

  const append = (terminal: Terminal, data: string) => {
    if (terminal.pending === "") terminal.pendingFrom = terminal.baseOffset + terminal.length;
    terminal.pending += data;
    terminal.chunks.push(data);
    terminal.length += data.length;
    if (terminal.length > maxBuffer * 2) {
      const joined = terminal.chunks.join("");
      const cut = joined.length - maxBuffer;
      terminal.chunks = [joined.slice(cut)];
      terminal.baseOffset += cut;
      terminal.length = maxBuffer;
    }
    terminal.timer ??= setTimeout(() => flush(terminal), FLUSH_MS);
  };

  const buffered = (terminal: Terminal) => {
    const joined = terminal.chunks.join("");
    // 只保留最近 maxBuffer 个字符
    if (joined.length <= maxBuffer) return { data: joined, from: terminal.baseOffset };
    const cut = joined.length - maxBuffer;
    return { data: joined.slice(cut), from: terminal.baseOffset + cut };
  };

  const killTree = (terminal: Terminal) => {
    if (terminal.exited !== null) return;
    // Windows 的 pty 不认信号(带信号会抛错):直接 kill,它会结束挂在这个控制台上的所有进程。
    // 不等 2 秒:删 worktree 前要关掉开在里面的终端,Windows 上进程的当前目录删不掉
    if (process.platform === "win32") {
      try {
        terminal.pty.kill();
      } catch {
        // 已经退出
      }
      return;
    }
    try {
      terminal.pty.kill("SIGHUP");
    } catch {
      // 已经退出
    }
    setTimeout(() => {
      if (terminal.exited !== null) return;
      try {
        process.kill(-terminal.pid, "SIGKILL");
      } catch {
        // 已经退出
      }
    }, KILL_AFTER_MS).unref();
  };

  /** 轮询前台进程:只在有活着的终端时跑,变了就推一条 activity。 */
  let poll: ReturnType<typeof setInterval> | null = null;
  const pollActivity = () => {
    const live = all().filter((terminal) => terminal.exited === null);
    if (live.length === 0) {
      if (poll !== null) clearInterval(poll);
      poll = null;
      return;
    }
    for (const terminal of live) {
      let foreground: string | undefined;
      try {
        foreground = terminal.pty.process;
      } catch {
        continue;
      }
      const label = foregroundLabel(foreground, terminal.shell);
      if (label === terminal.label) continue;
      terminal.label = label;
      emit(terminal, { kind: "activity", label });
    }
  };
  const remove = (threadId: string, terminalId: string) => {
    const map = threads.get(threadId);
    const terminal = map?.get(terminalId);
    if (map === undefined || terminal === undefined) return;
    map.delete(terminalId);
    if (map.size === 0) threads.delete(threadId);
    if (terminal.timer !== null) clearTimeout(terminal.timer);
    terminal.timer = null;
    terminal.listeners.clear();
    killTree(terminal);
  };
  return {
    count: (): number => all().filter((t) => t.exited === null).length,
    get(threadId: string, terminalId?: string): TerminalInfo | null {
      const terminal = find(threadId, terminalId);
      return terminal === undefined ? null : infoOf(terminal);
    },
    /** 线程里还记着的终端(含已退出的),按 id 排。 */
    list(threadId: string): TerminalInfo[] {
      return [...(threads.get(threadId)?.values() ?? [])]
        .map(infoOf)
        .sort((a, b) => a.terminalId.localeCompare(b.terminalId, "en", { numeric: true }));
    },
    /** 线程里活着的终端的 shell pid 和最近一段输出(找开发服务器的端口和地址用)。 */
    live(threadId: string, tailChars = 64 * 1024): Array<{ pid: number; output: string }> {
      return [...(threads.get(threadId)?.values() ?? [])]
        .filter((terminal) => terminal.exited === null)
        .map((terminal) => {
          const joined = terminal.chunks.join("");
          return { pid: terminal.pid, output: joined.slice(-tailChars) };
        });
    },
    /** 线程有没有活着的终端(自动收纳要避开它们)。 */
    hasLive(threadId: string): boolean {
      return [...(threads.get(threadId)?.values() ?? [])].some((t) => t.exited === null);
    },
    /**
     * 这个终端还活着就接回它;否则(没有或已退出)新开一个。
     * 一个线程活着的终端超过 `MAX_TERMINALS_PER_THREAD` 时拒绝新开。
     */
    open(input: {
      threadId: string;
      terminalId?: string;
      cwd: string;
      cols: number;
      rows: number;
      /** 只给这个终端加的环境变量。 */
      env?: NodeJS.ProcessEnv;
    }): TerminalInfo {
      const terminalId = input.terminalId ?? DEFAULT_TERMINAL_ID;
      const existing = find(input.threadId, terminalId);
      if (existing !== undefined && existing.exited === null) return infoOf(existing);
      const siblings = threads.get(input.threadId) ?? new Map<string, Terminal>();
      const live = [...siblings.values()].filter((t) => t.exited === null).length;
      if (live >= MAX_TERMINALS_PER_THREAD)
        throw new Error(`At most ${MAX_TERMINALS_PER_THREAD} terminals per conversation.`);
      // 默认 shell 按平台选(Windows 是 PowerShell,见 shell.ts),调用方给了就按给的来
      const spec =
        options.shell === undefined
          ? interactiveShell(process.platform, { ...process.env, ...options.env })
          : { command: options.shell, args: options.shellArgs ?? ["-l"] };
      const child = pty.spawn(spec.command, [...spec.args], {
        name: "xterm-256color",
        cols: input.cols,
        rows: input.rows,
        cwd: input.cwd,
        env: {
          ...process.env,
          ...options.env,
          ...input.env,
          TERM: "xterm-256color",
          COLORTERM: "truecolor",
        } as Record<string, string>,
      });
      const terminal: Terminal = {
        terminalId,
        pty: child,
        shell: spec.command,
        label: null,
        pid: child.pid,
        cols: input.cols,
        rows: input.rows,
        sized: false,
        exited: null,
        chunks: [],
        length: 0,
        baseOffset: 0,
        pending: "",
        pendingFrom: 0,
        timer: null,
        listeners: new Set(),
      };
      child.onData((data) => append(terminal, data));
      child.onExit(({ exitCode, signal }) => {
        terminal.exited = { exitCode, signal: signal ?? null };
        terminal.label = null;
        flush(terminal);
        emit(terminal, { kind: "exit", exitCode, signal: signal ?? null });
      });
      siblings.set(terminalId, terminal);
      threads.set(input.threadId, siblings);
      if (poll === null) {
        poll = setInterval(pollActivity, ACTIVITY_POLL_MS);
        poll.unref();
      }
      return infoOf(terminal);
    },
    write(threadId: string, data: string, terminalId?: string): void {
      const terminal = find(threadId, terminalId);
      if (terminal === undefined || terminal.exited !== null) return;
      terminal.pty.write(data);
    },
    /** 等终端就绪再写(见 `READY_POLL_MS` 处);要不要带回车由 `data` 决定。 */
    async typeWhenReady(threadId: string, data: string, terminalId?: string): Promise<void> {
      const terminal = find(threadId, terminalId);
      if (terminal === undefined) return;
      const started = Date.now();
      let seen = "";
      let quietSince = started;
      while (Date.now() - started < READY_TIMEOUT_MS) {
        await new Promise((resolve) => setTimeout(resolve, READY_POLL_MS));
        // 这期间终端被关掉或退出了
        if (find(threadId, terminalId) !== terminal || terminal.exited !== null) return;
        const produced = terminal.baseOffset + terminal.length;
        const state = `${produced}:${terminal.sized}`;
        if (state !== seen) {
          seen = state;
          quietSince = Date.now();
        } else if (terminal.sized && produced > 0 && Date.now() - quietSince >= READY_QUIET_MS)
          break;
      }
      this.write(threadId, data, terminalId);
    },
    resize(threadId: string, cols: number, rows: number, terminalId?: string): void {
      const terminal = find(threadId, terminalId);
      if (terminal === undefined || terminal.exited !== null) return;
      terminal.pty.resize(cols, rows);
      terminal.cols = cols;
      terminal.rows = rows;
      terminal.sized = true;
    },
    /**
     * 订阅输出:游标合法就只补发 afterOffset 之后的,否则(第一次、游标太旧或比现在还新)发快照。
     * 接着是一条 activity(当前前台进程),之后是实时输出;终端已退出时会补一条 exit。
     * 返回取消函数,没有这个终端返回 null。
     */
    subscribe(
      threadId: string,
      afterOffset: number | undefined,
      send: (item: TerminalStreamItem) => void,
      terminalId?: string,
    ): (() => void) | null {
      const terminal = find(threadId, terminalId);
      if (terminal === undefined) return null;
      flush(terminal); // 把还没发出去的合并输出先发给已有订阅者,保证新订阅者的起点是干净的
      const end = terminal.baseOffset + terminal.length;
      const { data, from } = buffered(terminal);
      if (afterOffset !== undefined && afterOffset >= from && afterOffset <= end) {
        const missed = data.slice(afterOffset - from);
        if (missed !== "") send({ kind: "output", offset: afterOffset, data: missed });
      } else send({ kind: "snapshot", offset: end, data });
      send({ kind: "activity", label: terminal.label });
      if (terminal.exited !== null) send({ kind: "exit", ...terminal.exited });
      terminal.listeners.add(send);
      return () => terminal.listeners.delete(send);
    },
    /** 结束终端(含它起的所有子进程)并忘掉它。没有就什么也不做。 */
    close(threadId: string, terminalId = DEFAULT_TERMINAL_ID): void {
      remove(threadId, terminalId);
    },
    /** 结束线程的所有终端(删线程时)。 */
    closeThread(threadId: string): void {
      for (const terminalId of threads.get(threadId)?.keys() ?? []) remove(threadId, terminalId);
    },
    closeAll(): void {
      for (const threadId of threads.keys()) this.closeThread(threadId);
      if (poll !== null) clearInterval(poll);
      poll = null;
    },
  };
}
export type Terminals = ReturnType<typeof createTerminals>;
