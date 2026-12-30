// "在终端中继续":关掉 zulv 的 agent 会话,把同一个会话交给 agent 自己的终端界面。
// Kiro 用租约保证一个会话只有一个进程能操作(kiro-cli 3.14.0 实测):zulv 的进程活着时 CLI 接不回,
// 关掉后才行;反过来 TUI 占着时 zulv 能 load、发消息会被拒绝,TUI 退出后恢复,并看得到 TUI 里的回合。
// Factory Droid 没有租约(1.42.0 实测):zulv 的进程活着时 `droid --resume` 也接得上,两边能同时往一个会话里写,
// 所以一样要先关会话。
import { isFactoryTarget } from "@zulv/usage/server";

interface ResumeTarget {
  readonly id: string;
  readonly base?: string;
  readonly command: ReadonlyArray<string>;
}

const isKiro = (agent: ResumeTarget): boolean => (agent.base ?? agent.id) === "kiro";

const isDroid = (agent: ResumeTarget): boolean =>
  isFactoryTarget({ agentId: agent.id, provider: agent.base ?? agent.id, command: agent.command });

/** 这个 agent 能不能在自己的终端界面里按会话 id 接回对话。 */
export const supportsTerminalResume = (agent: ResumeTarget): boolean =>
  isKiro(agent) || isDroid(agent);

/** 会话 id 是 agent 给的,要打进 shell:只认这些字符。 */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

const PLAIN = /^[A-Za-z0-9_./:@=-]+$/;

const quote = (word: string, platform: NodeJS.Platform): string => {
  if (platform === "win32")
    return /^[A-Za-z0-9_.:@\\/=-]+$/.test(word) && !word.startsWith("@")
      ? word
      : `'${word.replaceAll("'", "''")}'`;
  return PLAIN.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
};

/**
 * 接回会话的命令行(不带回车);不支持或会话 id 不对劲是 null。`launch` 是启动 agent 的完整命令:
 * Kiro 只用程序名;droid 可能经 `npx droid@…` 启动,取 `exec` 子命令之前的部分。
 */
export function terminalResumeCommand(
  agent: ResumeTarget,
  launch: ReadonlyArray<string>,
  sessionId: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!supportsTerminalResume(agent) || !SESSION_ID.test(sessionId)) return null;
  const exec = launch.indexOf("exec");
  const words = isKiro(agent) ? launch.slice(0, 1) : launch.slice(0, exec === -1 ? 0 : exec);
  if (words.length === 0) return null;
  const quoted = words.map((word) => quote(word, platform));
  // PowerShell:带引号的路径要用 `&` 调用
  if (platform === "win32" && quoted[0] !== words[0]) quoted[0] = `& ${quoted[0]}`;
  const resume = isKiro(agent) ? "chat --resume-id" : "--resume";
  return `${quoted.join(" ")} ${resume} ${sessionId}`;
}
