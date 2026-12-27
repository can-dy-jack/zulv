import type { AgentProcess } from "@zulv/contracts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { descendants } from "../workspace/processTree.ts";

const execFileAsync = promisify(execFile);

/**
 * agent 启动的进程(对话详情卡片的"后台任务"):线程 agent 进程的子孙里,agent 刚起来那一阵
 * (`STARTUP_GRACE_SECONDS`)之后才起的、最上层的进程,每个就是 agent 跑的一条命令(Claude Code 的 Bash
 * 经过 shell,Codex 的 `zsh -lc` 会被 shell 直接 exec 成命令本身),还活着就列出来——前台正在跑的长命令和
 * 留在后台的 dev server 都算。ACP v1 没有后台任务的标准信号,所以看进程树,和 agent 是谁无关。
 * agent 刚起来时起的进程(Claude Code 的 CLI、MCP 服务器)当作 agent 自己的一部分,不列出、往下找。
 * 边界:自己 daemon 化(被 init 收养)的进程看不到;MCP 服务器之后再起的子进程会被列出;Windows 查不到进程树。
 */

/** agent 启动后这么多秒内起的进程算 agent 自己的(CLI、MCP 服务器、助手进程)。 */
export const STARTUP_GRACE_SECONDS = 15;
const LABEL_MAX = 200;
const COMMAND_TIMEOUT_MS = 5000;
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "ash"]);

export interface PsProcess {
  readonly pid: number;
  readonly ppid: number;
  readonly elapsedSeconds: number;
  readonly command: string;
}

/** `ps` 的 etime:`[[dd-]hh:]mm:ss`。认不出返回 null。 */
export function parseEtime(text: string): number | null {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (match === null) return null;
  const [, days = "0", hours = "0", minutes, seconds] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/** `ps -A -ww -o pid=,ppid=,etime=,command=` 的输出。 */
export function parsePsProcesses(output: string): PsProcess[] {
  const processes: PsProcess[] = [];
  for (const line of output.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    if (match === null) continue;
    const elapsedSeconds = parseEtime(match[3]!);
    if (elapsedSeconds === null) continue;
    processes.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      elapsedSeconds,
      command: match[4]!.trim(),
    });
  }
  return processes;
}

/** 命令行的第一个词是不是 shell(登录 shell 显示成 `-zsh`)。 */
function isShell(command: string): boolean {
  const first = command.split(/\s+/, 1)[0] ?? "";
  return SHELLS.has(first.slice(first.lastIndexOf("/") + 1).replace(/^-/, ""));
}

/**
 * 显示用的命令:不是 shell 就是命令行本身(第一个词只留文件名);shell 取 `-c` 脚本(`ps` 里引号已经没了,`-c` 之后整段都算);Claude Code 的包装
 * `source <快照> && eval '<命令>' < /dev/null && pwd -P >| <临时文件>` 解出 `<命令>`。只留第一行,截到 200 字。
 */
export function commandLabel(command: string): string {
  const words = command.split(/\s+/);
  if (!isShell(command)) {
    const first = words[0] ?? "";
    return clip([first.slice(first.lastIndexOf("/") + 1), ...words.slice(1)].join(" "));
  }
  let script: string | null = null;
  for (let index = 1; index < words.length; index += 1) {
    const word = words[index]!;
    if (!word.startsWith("-")) break;
    if (/^-[a-z]*c[a-z]*$/i.test(word)) {
      let rest = index + 1;
      while (rest < words.length && /^-[a-z]+$/i.test(words[rest]!)) rest += 1;
      script = words.slice(rest).join(" ");
      break;
    }
  }
  let label = script ?? command;
  const evaluated =
    /\beval '((?:[^']|'\\'')*)'/.exec(label) ?? /\beval "((?:[^"\\]|\\.)*)"/.exec(label);
  if (evaluated !== null) label = evaluated[1]!.replaceAll("'\\''", "'");
  return clip(label);
}

/** 只留第一行,截到 `LABEL_MAX` 字。 */
function clip(text: string): string {
  const line = (text.split("\n", 1)[0] ?? "").trim();
  return line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line;
}

/** agent 子孙里刚起来那一阵之后才起的、最上层的进程(更早的当作 agent 自己的,往下找)。 */
export function pickAgentProcesses(
  processes: ReadonlyArray<PsProcess>,
  agentPid: number,
): AgentProcess[] {
  const byPid = new Map(processes.map((entry) => [entry.pid, entry]));
  const agent = byPid.get(agentPid);
  if (agent === undefined) return [];
  const children = new Map<number, PsProcess[]>();
  for (const entry of processes) {
    if (entry.pid === entry.ppid) continue;
    const list = children.get(entry.ppid) ?? [];
    list.push(entry);
    children.set(entry.ppid, list);
  }
  const picked: AgentProcess[] = [];
  const seen = new Set<number>([agentPid]);
  const queue = [...(children.get(agentPid) ?? [])];
  while (queue.length > 0) {
    const entry = queue.shift()!;
    if (seen.has(entry.pid)) continue;
    seen.add(entry.pid);
    if (agent.elapsedSeconds - entry.elapsedSeconds < STARTUP_GRACE_SECONDS) {
      queue.push(...(children.get(entry.pid) ?? []));
      continue;
    }
    picked.push({
      pid: entry.pid,
      command: commandLabel(entry.command),
      elapsedSeconds: entry.elapsedSeconds,
    });
  }
  return picked.sort((a, b) => b.elapsedSeconds - a.elapsedSeconds || a.pid - b.pid);
}

export interface AgentProcessesDeps {
  /** 线程的 agent 进程 pid;没有会话是 null。 */
  readonly agentPid: (threadId: string) => number | null;
  readonly platform?: NodeJS.Platform;
  /** 跑外部命令,返回 stdout。 */
  readonly run?: (command: string, args: ReadonlyArray<string>) => Promise<string>;
  readonly kill?: (pid: number, signal: NodeJS.Signals) => void;
}

const defaultRun = async (command: string, args: ReadonlyArray<string>) =>
  (
    await execFileAsync(command, [...args], {
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 8 << 20,
      windowsHide: true,
    })
  ).stdout;

export function createAgentProcesses(deps: AgentProcessesDeps) {
  const platform = deps.platform ?? process.platform;
  const run = deps.run ?? defaultRun;
  const kill = deps.kill ?? ((pid, signal) => process.kill(pid, signal));

  /** 这台机器的进程表;Windows 或查不到是 null。 */
  async function snapshot(): Promise<PsProcess[] | null> {
    if (platform === "win32") return null;
    try {
      return parsePsProcesses(await run("ps", ["-A", "-ww", "-o", "pid=,ppid=,etime=,command="]));
    } catch {
      return null;
    }
  }

  return {
    /** 线程 agent 启动的进程;查不到进程树(Windows、ps 出错)是 null,没有会话是空列表。 */
    async list(threadId: string): Promise<AgentProcess[] | null> {
      const agent = deps.agentPid(threadId);
      const processes = await snapshot();
      if (processes === null) return null;
      return agent === null ? [] : pickAgentProcesses(processes, agent);
    },
    /** 结束这个线程的一个 agent 进程(连同子孙,SIGTERM);它已经不在列表里了返回 false。 */
    async stop(threadId: string, pid: number): Promise<boolean> {
      const agent = deps.agentPid(threadId);
      const processes = await snapshot();
      if (agent === null || processes === null) return false;
      if (!pickAgentProcesses(processes, agent).some((entry) => entry.pid === pid)) return false;
      const tree = new Map<number, number[]>();
      for (const entry of processes) {
        const list = tree.get(entry.ppid) ?? [];
        list.push(entry.pid);
        tree.set(entry.ppid, list);
      }
      for (const target of descendants(tree, [pid])) {
        try {
          kill(target, "SIGTERM");
        } catch {
          // 已经退出了
        }
      }
      return true;
    },
  };
}

export type AgentProcesses = ReturnType<typeof createAgentProcesses>;
