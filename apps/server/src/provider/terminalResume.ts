// "在终端中继续":关掉 zulv 的 agent 会话,把同一个会话交给 agent 自己的终端界面。
// Kiro 用租约保证一个会话只有一个进程能操作(kiro-cli 3.14.0 实测):zulv 的进程活着时 CLI 接不回,
// 关掉后才行;反过来 TUI 占着时 zulv 能 load、发消息会被拒绝,TUI 退出后恢复,并看得到 TUI 里的回合。

interface ResumeTarget {
  readonly id: string;
  readonly base?: string;
}

/** 这个 agent 能不能在自己的终端界面里按会话 id 接回对话。 */
export const supportsTerminalResume = (agent: ResumeTarget): boolean =>
  (agent.base ?? agent.id) === "kiro";

/** 会话 id 是 agent 给的,要打进 shell:只认这些字符。 */
const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;

const PLAIN = /^[A-Za-z0-9_./:@=-]+$/;

/** 接回会话的命令行(不带回车);不支持或会话 id 不对劲是 null。`executable` 是启动 agent 用的那个程序。 */
export function terminalResumeCommand(
  agent: ResumeTarget,
  executable: string,
  sessionId: string,
  platform: NodeJS.Platform = process.platform,
): string | null {
  if (!supportsTerminalResume(agent) || !SESSION_ID.test(sessionId)) return null;
  let program = executable;
  if (platform === "win32") {
    // PowerShell:带引号的路径要用 `&` 调用
    if (!/^[A-Za-z0-9_.:\\/-]+$/.test(executable))
      program = `& '${executable.replaceAll("'", "''")}'`;
  } else if (!PLAIN.test(executable)) program = `'${executable.replaceAll("'", `'\\''`)}'`;
  return `${program} chat --resume-id ${sessionId}`;
}
