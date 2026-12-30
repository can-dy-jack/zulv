import {
  isPluginRelativePath,
  isRecord,
  isStringArray,
  isStringRecord,
  isValidCommandToken,
  isValidExtensions,
  parseJson,
  specVersionOf,
  type SpecVersion,
} from "./spec.ts";

/** `mcp.json` 里的一个服务(§7.2.1),已校验;路径和占位符还没解开。 */
export type PluginMcpServer =
  | {
      readonly name: string;
      readonly type: "stdio";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string>>;
      /** 不写就是插件根目录。 */
      readonly cwd?: string;
    }
  | {
      readonly name: string;
      readonly type: "streamable-http" | "sse";
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

export type McpTransport = PluginMcpServer["type"];

export type McpConfigResult =
  | {
      readonly ok: true;
      readonly servers: ReadonlyArray<PluginMcpServer>;
      /** 被跳过的服务和原因(§7.2.2 第 3 条:跳过单个,其余照常)。 */
      readonly issues: ReadonlyArray<{ readonly server: string; readonly message: string }>;
    }
  | { readonly ok: false; readonly error: string };

const STDIO_FIELDS = new Set(["type", "command", "args", "env", "cwd", "extensions"]);
const REMOTE_FIELDS = new Set(["type", "url", "headers", "extensions"]);
const RESERVED_ENV = new Set(["PLUGIN_ROOT", "PLUGIN_DATA"]);

/** RFC 9110 的 token:头名字能用的字符。 */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** 头的值:可见字符、空格和制表符,不能有控制字符(防止拆出新的头)。 */
const HEADER_VALUE = /^[\t\x20-\x7e\x80-\uffff]*$/;

/** `localhost` 或回环 IP 字面量(§7.2.1:只有它们可以用明文 HTTP)。 */
export function isLoopbackHost(hostname: string): boolean {
  if (hostname === "localhost") return true;
  if (hostname === "[::1]") return true;
  const parts = hostname.split(".");
  return (
    parts.length === 4 &&
    parts[0] === "127" &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  );
}

/** 远程服务的 URL 有什么问题;没问题是 null。 */
export function mcpUrlProblem(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "url must be an absolute HTTP or HTTPS URL";
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:")
    return "url must be an absolute HTTP or HTTPS URL";
  if (parsed.username !== "" || parsed.password !== "") return "url must not contain user info";
  if (url.includes("#")) return "url must not contain a fragment";
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname))
    return "url must use HTTPS unless it points at localhost";
  return null;
}

/** 一组请求头有什么问题;没问题是 null。名字不分大小写重复也算错。 */
export function headersProblem(headers: Readonly<Record<string, string>>): string | null {
  const seen = new Set<string>();
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name)) return `header name "${name}" is not valid`;
    if (!HEADER_VALUE.test(value)) return `header "${name}" has an invalid value`;
    const lower = name.toLowerCase();
    if (seen.has(lower)) return `header "${name}" appears more than once`;
    seen.add(lower);
  }
  return null;
}

/** stdio 服务的 `cwd`(§7.2.1):`./…`、`${PLUGIN_ROOT}[/…]` 或 `${PLUGIN_DATA}[/…]`,且字面上不跳出。 */
export function isValidServerCwd(cwd: string): boolean {
  for (const prefix of ["${PLUGIN_ROOT}", "${PLUGIN_DATA}"]) {
    if (cwd === prefix) return true;
    if (cwd.startsWith(`${prefix}/`)) return isPluginRelativePath(`.${cwd.slice(prefix.length)}`);
  }
  return isPluginRelativePath(cwd);
}

export interface McpParseOptions {
  /**
   * 允许 `command` 是绝对路径。只给 zulv 自己生成的"手动添加的服务":用户在设置里填的是本机上的程序,
   * 插件包里的仍然只能是裸名或插件内路径(§7.2.1)。
   */
  readonly allowAbsoluteCommand?: boolean;
}

const isAbsoluteCommand = (command: string): boolean =>
  command.startsWith("/") || /^[A-Za-z]:[\\/]/.test(command);

function parseServer(
  name: string,
  raw: unknown,
  options: McpParseOptions,
): PluginMcpServer | string {
  if (name === "") return "server name must not be empty";
  if (!isRecord(raw)) return "server configuration must be an object";
  if (raw.extensions !== undefined && !isValidExtensions(raw.extensions))
    return "extensions must map reverse-domain namespaces to objects";
  if (raw.type === "stdio") {
    const unknown = Object.keys(raw).find((key) => !STDIO_FIELDS.has(key));
    if (unknown !== undefined) return `unknown field "${unknown}" for a stdio server`;
    if (
      typeof raw.command !== "string" ||
      !(
        isValidCommandToken(raw.command) ||
        (options.allowAbsoluteCommand === true &&
          isAbsoluteCommand(raw.command) &&
          !raw.command.includes("\0"))
      )
    )
      return "command must be one executable name or a ./ path inside the plugin";
    if (raw.args !== undefined && !isStringArray(raw.args)) return "args must be strings";
    if (raw.env !== undefined && !isStringRecord(raw.env)) return "env values must be strings";
    const env = (raw.env as Record<string, string> | undefined) ?? {};
    const reserved = Object.keys(env).find((key) => RESERVED_ENV.has(key.toUpperCase()));
    if (reserved !== undefined) return `env must not set ${reserved}`;
    if (raw.cwd !== undefined && (typeof raw.cwd !== "string" || !isValidServerCwd(raw.cwd)))
      return "cwd must be a ./ path, ${PLUGIN_ROOT} or ${PLUGIN_DATA}";
    return {
      name,
      type: "stdio",
      command: raw.command,
      args: (raw.args as string[] | undefined) ?? [],
      env,
      ...(raw.cwd === undefined ? {} : { cwd: raw.cwd as string }),
    };
  }
  if (raw.type === "streamable-http" || raw.type === "sse") {
    const unknown = Object.keys(raw).find((key) => !REMOTE_FIELDS.has(key));
    if (unknown !== undefined) return `unknown field "${unknown}" for a ${raw.type} server`;
    if (typeof raw.url !== "string") return "url is required";
    const urlProblem = mcpUrlProblem(raw.url);
    if (urlProblem !== null) return urlProblem;
    if (raw.headers !== undefined && !isStringRecord(raw.headers))
      return "header values must be strings";
    const headers = (raw.headers as Record<string, string> | undefined) ?? {};
    const headerProblem = headersProblem(headers);
    if (headerProblem !== null) return headerProblem;
    return { name, type: raw.type, url: raw.url, headers };
  }
  return typeof raw.type === "string" ? `unknown type "${raw.type}"` : "type is required";
}

/**
 * 解析 `mcp.json`。整个文件不合格(不是 JSON、版本不认识或和 `plugin.json` 不一致、顶层字段不对)
 * 是 `ok: false`,这个插件的 MCP 整体停用;单个服务不合格只跳过它(§7.2.2)。
 */
export function parseMcpConfig(
  text: string,
  pluginVersion: SpecVersion,
  options: McpParseOptions = {},
): McpConfigResult {
  const parsed = parseJson(text);
  if (!parsed.ok) return { ok: false, error: `mcp.json is ${parsed.error}` };
  const raw = parsed.value;
  if (!isRecord(raw)) return { ok: false, error: "mcp.json must contain a JSON object." };
  const version = specVersionOf(raw.$schema, "mcp");
  if (version === null)
    return { ok: false, error: "mcp.json has a missing or unsupported $schema." };
  if (version !== pluginVersion)
    return {
      ok: false,
      error: `mcp.json targets Agent Plugins ${version} but plugin.json targets ${pluginVersion}.`,
    };
  const unknown = Object.keys(raw).find((key) => key !== "$schema" && key !== "mcpServers");
  if (unknown !== undefined)
    return { ok: false, error: `mcp.json has an unknown field "${unknown}".` };
  if (!isRecord(raw.mcpServers))
    return { ok: false, error: 'mcp.json field "mcpServers" must be an object.' };
  const servers: PluginMcpServer[] = [];
  const issues: Array<{ server: string; message: string }> = [];
  for (const [name, value] of Object.entries(raw.mcpServers)) {
    const server = parseServer(name, value, options);
    if (typeof server === "string") issues.push({ server: name, message: server });
    else servers.push(server);
  }
  return { ok: true, servers, issues };
}

/** 展开 `${PLUGIN_ROOT}` / `${PLUGIN_DATA}`(§9.2):一遍、不递归,别的 `${…}` 原样保留。 */
export function expandPlaceholders(
  text: string,
  values: { readonly root: string; readonly data: string },
): string {
  return text.replace(/\$\{PLUGIN_(ROOT|DATA)\}/g, (_, which: string) =>
    which === "ROOT" ? values.root : values.data,
  );
}
