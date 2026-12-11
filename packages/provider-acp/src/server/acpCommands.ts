import type { SlashCommandInfo } from "@zulv/provider-core/server/adapter";

/** `available_commands_update` 里的一条命令(ACP 的 AvailableCommand)。 */
export interface AcpAvailableCommand {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly input?: unknown;
}

/**
 * ACP 的命令列表转成适配器的形状:`input` 为 null/没有 = 不收参数,是对象就收(`hint` 是参数提示)。
 * 名字去掉前导 `/`,空名字丢掉;更多的清理(长度、去重、数量)由服务端统一做。
 */
export function acpSlashCommands(
  commands: ReadonlyArray<AcpAvailableCommand> | null | undefined,
): SlashCommandInfo[] {
  return (commands ?? []).flatMap((command) => {
    const name = typeof command.name === "string" ? command.name.trim().replace(/^\/+/, "") : "";
    if (name === "") return [];
    const description =
      typeof command.description === "string" ? command.description.trim() : undefined;
    const input =
      typeof command.input === "object" && command.input !== null
        ? (command.input as { hint?: unknown })
        : undefined;
    const hint = typeof input?.hint === "string" ? input.hint.trim() : undefined;
    return [
      {
        name,
        ...(description ? { description } : {}),
        ...(input === undefined ? {} : { input: hint ? { hint } : {} }),
      },
    ];
  });
}
