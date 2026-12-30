// Agent Plugins 规范(https://agent-plugins.org/specification)里和版本、通用校验有关的部分。
// 只认 1.0.0 和 1.1.0;1.0.0 没有 hooks。加载时不联网取 schema(规范要求)。

export const SPEC_VERSIONS = ["1.0.0", "1.1.0"] as const;
export type SpecVersion = (typeof SPEC_VERSIONS)[number];

export type SchemaKind = "plugin" | "mcp" | "hooks";

export const schemaUrl = (version: SpecVersion, kind: SchemaKind): string =>
  `https://agent-plugins.org/schemas/${version}/${kind}.schema.json`;

/** `$schema` 对应的规范版本;不认识(含 1.0.0 的 hooks,那一版没有 hooks)是 null。 */
export function specVersionOf(schema: unknown, kind: SchemaKind): SpecVersion | null {
  if (typeof schema !== "string") return null;
  for (const version of SPEC_VERSIONS) {
    if (kind === "hooks" && version === "1.0.0") continue;
    if (schema === schemaUrl(version, kind)) return version;
  }
  return null;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

export const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((item) => typeof item === "string");

/** 解析 JSON;失败给一句英文原因。 */
export function parseJson(
  text: string,
): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, error: `not valid JSON: ${(error as Error).message}` };
  }
}

/**
 * 插件内相对路径(规范 §4.1):以 `./` 开头,按字面规范化后不跳出插件根。
 * 只看字面;符号链接解开后还在不在根里由读文件的一方检查。
 */
export function isPluginRelativePath(path: string): boolean {
  if (!path.startsWith("./")) return false;
  if (path.includes("\0") || path.includes("\\")) return false;
  let depth = 0;
  for (const part of path.slice(2).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      depth -= 1;
      if (depth < 0) return false;
    } else depth += 1;
  }
  return true;
}

/**
 * 处理器 / stdio 服务的 `command`:一个可执行文件,要么是裸名(不含路径分隔符),要么是插件内相对路径。
 * 不是一整行 shell 命令,所以裸名带空白的拒绝(`npx -y x` 这种);相对路径里的空格是文件名的一部分。
 */
export function isValidCommandToken(command: string): boolean {
  if (command === "" || command.includes("\0") || /[\r\n]/.test(command)) return false;
  if (command.startsWith("./")) return isPluginRelativePath(command) && /[^./]/.test(command);
  return (
    !/\s/.test(command) &&
    !command.includes("/") &&
    !command.includes("\\") &&
    command !== "." &&
    command !== ".."
  );
}

/**
 * `extensions` 字段(§8.1):对象,键是反向域名命名空间,值是对象。内容不校验(不实现的命名空间原样忽略)。
 * 命名空间的写法规范只是 SHOULD,所以这里只要求至少有一个点。
 */
export function isValidExtensions(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Object.entries(value).every(
    ([key, item]) => /^[^.\s]+(\.[^.\s]+)+$/.test(key) && isRecord(item),
  );
}
