import type { Scope } from "@zulv/contracts";
import * as Schema from "effect/Schema";

/** MCP 工具的公共部分(mcp.ts 和各功能组自己的工具,比如 browser/browserTools.ts,都用它)。 */

export interface McpPrincipal {
  readonly scopes: ReadonlySet<Scope>;
  /** 限定在这个项目内(agent 令牌);没有就是不限。 */
  readonly projectId?: string;
  /** 这个令牌属于哪个线程的 agent(只有 agent 令牌有);浏览器之类"操作自己线程"的工具靠它。 */
  readonly threadId?: string;
}

/** 给调用方看的错误:原样作为工具结果(isError)返回,不记日志。 */
export class ToolError extends Error {}

/** 工具直接给出 MCP 的 content 数组(比如图片);普通返回值会被转成一段 JSON 文本。 */
export class ToolContent {
  readonly content: ReadonlyArray<Record<string, unknown>>;
  constructor(content: ReadonlyArray<Record<string, unknown>>) {
    this.content = content;
  }
}

export interface Tool {
  readonly name: string;
  /** 函数:按调用方现写(例如列出这个项目里能用的技能)。 */
  readonly description: string | ((principal: McpPrincipal) => string);
  readonly scope: Scope;
  readonly inputSchema: Record<string, unknown>;
  /** 除了权限范围之外,这个调用方能不能看到(用)这个工具;不写就是能。 */
  readonly visible?: (principal: McpPrincipal) => boolean;
  /** 只读(MCP 的 readOnlyHint);不写就按权限范围是不是 read 算。 */
  readonly readOnly?: boolean;
  readonly run: (args: unknown, principal: McpPrincipal) => unknown;
}

export function decodeArgs<A>(schema: Schema.Decoder<A>, args: unknown): A {
  try {
    return Schema.decodeUnknownSync(schema)(args ?? {});
  } catch (error) {
    throw new ToolError(
      `Invalid arguments: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
