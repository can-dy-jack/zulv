import type { HookHandler } from "./hooks.ts";
import type { PluginMcpServer } from "./mcp.ts";

/** 安装前要用户确认的一条:插件会在服务端那台电脑上执行的命令,或会连接的地址。 */
export type PluginEffect =
  | {
      readonly kind: "command";
      /** 来自哪里:`mcp:<服务>` 或 `hook:<事件>`。 */
      readonly source: string;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    }
  | { readonly kind: "url"; readonly source: string; readonly url: string };

/** 列出插件会执行的全部命令和会连接的全部地址(安装确认用),顺序固定。 */
export function pluginEffects(input: {
  readonly servers: ReadonlyArray<PluginMcpServer>;
  readonly hooks: ReadonlyArray<HookHandler>;
}): PluginEffect[] {
  const effects: PluginEffect[] = [];
  for (const server of input.servers)
    effects.push(
      server.type === "stdio"
        ? {
            kind: "command",
            source: `mcp:${server.name}`,
            command: server.command,
            args: server.args,
          }
        : { kind: "url", source: `mcp:${server.name}`, url: server.url },
    );
  for (const hook of input.hooks)
    effects.push({
      kind: "command",
      source: `hook:${hook.event}`,
      command: hook.command,
      args: hook.args,
    });
  return effects;
}

const effectKey = (effect: PluginEffect): string =>
  JSON.stringify(
    effect.kind === "command"
      ? [effect.kind, effect.source, effect.command, effect.args]
      : [effect.kind, effect.source, effect.url],
  );

/** 更新前后会执行的命令或会连接的地址有没有变(变了要重新确认,§4 安全)。 */
export function effectsChanged(
  before: ReadonlyArray<PluginEffect>,
  after: ReadonlyArray<PluginEffect>,
): boolean {
  const old = new Set(before.map(effectKey));
  return after.length !== before.length || after.some((effect) => !old.has(effectKey(effect)));
}
