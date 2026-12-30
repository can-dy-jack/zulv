import type { McpServerConfig, McpTransports } from "@zulv/provider-core/server/adapter";

/** agent 在 `initialize` 里声明的 MCP 传输方式。stdio 是 ACP 的基线,不用声明。 */
export interface AcpMcpCapabilities {
  readonly http?: boolean;
  readonly sse?: boolean;
}

/** ACP `session/new` / `load` / `resume` / `fork` 的 `mcpServers` 一项。 */
export type AcpMcpServer =
  | {
      readonly type: "http" | "sse";
      readonly name: string;
      readonly url: string;
      readonly headers: Array<{ name: string; value: string }>;
    }
  | {
      readonly name: string;
      readonly command: string;
      readonly args: string[];
      readonly env: Array<{ name: string; value: string }>;
    };

/** agent 声明的能力 → 收哪些传输方式。`sse: false` 见 `acpMcpServers`。 */
export const acpMcpTransports = (
  capabilities: AcpMcpCapabilities | undefined,
  options: { readonly sse?: boolean } = {},
): McpTransports => ({
  stdio: true,
  http: capabilities?.http === true,
  sse: capabilities?.sse === true && options.sse !== false,
});

/**
 * 把要接的服务翻成 ACP 的形状,去掉 agent 不支持的传输方式:HTTP / SSE 要 agent 声明过才传
 * (不能假装它能用);`sse: false` 是适配器明确知道这个 agent 收到 SSE 会让整个请求失败
 * (Codex、opencode、DeepSeek),即使它声明了也不传。stdio 的 ACP 形状没有 `type` 字段。
 */
export function acpMcpServers(
  servers: ReadonlyArray<McpServerConfig>,
  capabilities: AcpMcpCapabilities | undefined,
  options: { readonly sse?: boolean } = {},
): AcpMcpServer[] {
  const transports = acpMcpTransports(capabilities, options);
  const result: AcpMcpServer[] = [];
  for (const server of servers) {
    if (server.type === "stdio") {
      result.push({
        name: server.name,
        command: server.command,
        args: [...server.args],
        env: server.env.map((entry) => ({ ...entry })),
      });
      continue;
    }
    if (!transports[server.type]) continue;
    result.push({
      type: server.type,
      name: server.name,
      url: server.url,
      headers: server.headers.map((header) => ({ ...header })),
    });
  }
  return result;
}
