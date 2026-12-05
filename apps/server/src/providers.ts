import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderAdapter } from "@zulv/provider-core/server/adapter";
import { createAcpAdapter } from "@zulv/provider-acp/server/acpAdapter";
import { createPiAdapter } from "@zulv/provider-pi/server/piAdapter";

export type ProviderId = "acp" | "pi";

export interface ProviderConfig {
  readonly id: ProviderId;
  readonly adapter: ProviderAdapter;
  readonly description: string;
}

const split = (command: string | undefined): string[] =>
  command?.trim().split(/\s+/).filter(Boolean) ?? [];

/**
 * 按环境变量选择 provider(MVP:整个服务端用同一个)。命令行按空白切分,不经过 shell。
 *   ZULV_PROVIDER=acp (默认)  ZULV_AGENT_COMMAND  任意 ACP agent,例如 "opencode acp";不设置时用内置 fake agent
 *   ZULV_PROVIDER=pi          ZULV_PI_COMMAND     默认 "pi"
 */
export function resolveProvider(
  env: NodeJS.ProcessEnv,
  fakeAgentCommand: ReadonlyArray<string>,
  /** pi 的会话文件放在这个目录下,不污染用户自己的 ~/.pi。 */
  sessionDir = join(tmpdir(), "zulv-pi-sessions"),
): ProviderConfig {
  const id = env.ZULV_PROVIDER ?? "acp";
  if (id === "pi") {
    const [command = "pi", ...args] = split(env.ZULV_PI_COMMAND);
    return {
      id,
      description: `pi (${[command, ...args].join(" ")})`,
      adapter: createPiAdapter({
        spawn: (cwd, sessionId) => ({
          command,
          args: [...args, "--mode", "rpc", "--session-dir", sessionDir, "--session-id", sessionId],
          cwd,
        }),
      }),
    };
  }
  if (id !== "acp") throw new Error(`Unknown ZULV_PROVIDER: ${id} (expected "acp" or "pi")`);
  const configured = split(env.ZULV_AGENT_COMMAND);
  const [command = process.execPath, ...args] =
    configured.length > 0 ? configured : fakeAgentCommand;
  return {
    id,
    description:
      configured.length > 0 ? `acp (${configured.join(" ")})` : "acp (built-in fake agent)",
    adapter: createAcpAdapter({ connect: (cwd) => ({ command, args, cwd }) }),
  };
}
