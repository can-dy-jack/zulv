/** 交给 agent 的服务名最长多少:工具名还要拼上 `mcp__` 和工具名,不少模型接口限 64 个字符。 */
export const MAX_SERVER_NAME = 40;

/** zulv 自己的 MCP 服务名,插件不能占。 */
export const RESERVED_SERVER_NAMES: ReadonlySet<string> = new Set(["zulv"]);

/** FNV-1a,只用来给截断的名字加个稳定的后缀。 */
function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36).padStart(7, "0").slice(0, 6);
}

/**
 * 插件的服务交给 agent 时用的名字:`<插件>_<服务>`,只含 `[A-Za-z0-9_]`(各家拼工具名、
 * Codex 认配置名的规则不一样,这是都能接受的子集)。太长就截断并加哈希后缀。
 */
export function deliveredServerName(plugin: string, server: string): string {
  const raw = `${plugin}_${server}`;
  const clean = raw.replace(/[^A-Za-z0-9_]/g, "_");
  if (clean.length <= MAX_SERVER_NAME) return clean;
  return `${clean.slice(0, MAX_SERVER_NAME - 7)}_${shortHash(raw)}`;
}

/**
 * 一批名字去重:撞了保留的名字或前面的名字,就在后面加 `_2`、`_3`。
 * 顺序固定(调用方按插件名、服务名排好),同一份配置每次得到同样的名字。
 */
export function uniqueNames(names: ReadonlyArray<string>): string[] {
  const used = new Set(RESERVED_SERVER_NAMES);
  return names.map((name) => {
    let candidate = name;
    for (let suffix = 2; used.has(candidate.toLowerCase()); suffix += 1)
      candidate = `${name.slice(0, MAX_SERVER_NAME - String(suffix).length - 1)}_${suffix}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}
