import type { SlashCommandInfo } from "@zulv/provider-core/server/adapter";

/**
 * Claude Code 的 Ultracode(让它自行编排多个子任务)没有 ACP 配置项,也不是思考强度的一档,
 * 只能通过 `/effort ultracode on|off` 这条命令开关(只对当前会话有效)。
 * 能不能用:agent 公布的 `/effort` 命令的参数提示里写着 `ultracode`,并且当前模型有 `xhigh` 档
 * (官方:不支持 xhigh 的模型用不了)。
 */
export function ultracodeSupported(
  commands: ReadonlyArray<SlashCommandInfo> | null,
  levels: ReadonlyArray<{ readonly id: string }>,
): boolean {
  const effort = commands?.find((command) => command.name === "effort");
  return (
    effort !== undefined &&
    /ultracode/i.test(effort.input?.hint ?? "") &&
    levels.some((level) => level.id === "xhigh")
  );
}

export const ultracodeCommand = (on: boolean): string => `/effort ultracode ${on ? "on" : "off"}`;
