import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  parseHooksConfig,
  parseManifest,
  parseMcpConfig,
  parseSkillFile,
  type HookHandler,
  type PluginManifest,
  type PluginMcpServer,
  type SkillInfo,
} from "@zulv/plugins";
import { isInside } from "./files.ts";

/** 读出来的插件。路径都还是插件里写的原样,投递时再解开。 */
export interface LoadedPlugin {
  readonly root: string;
  readonly manifest: PluginManifest;
  readonly servers: ReadonlyArray<PluginMcpServer>;
  readonly skills: ReadonlyArray<SkillInfo>;
  readonly hooks: ReadonlyArray<HookHandler>;
  /** 跳过的组件和原因(英文)。 */
  readonly issues: ReadonlyArray<string>;
}

export type LoadResult =
  | { readonly ok: true; readonly plugin: LoadedPlugin }
  | { readonly ok: false; readonly error: string };

export interface LoadOptions {
  /** zulv 生成的"手动添加的服务":允许绝对路径的命令。 */
  readonly manual?: boolean;
}

type Kind = "file" | "directory";

/**
 * 插件里固定位置的东西(§6):不在是 `absent`;在但不是该有的类型、或解开后跳出插件根是 `invalid`。
 */
function locate(root: string, name: string, kind: Kind): { path: string } | "absent" | "invalid" {
  const path = join(root, name);
  try {
    lstatSync(path);
  } catch {
    return "absent";
  }
  try {
    const real = realpathSync(path);
    if (!isInside(root, real)) return "invalid";
    const info = statSync(real);
    return (kind === "file" ? info.isFile() : info.isDirectory()) ? { path: real } : "invalid";
  } catch {
    return "invalid";
  }
}

/** 插件内相对路径(`./…`)解开后是不是插件里真实存在、且是这种类型的东西。 */
function containedPath(root: string, relative: string, kind: Kind | "any"): boolean {
  try {
    const real = realpathSync(join(root, relative));
    if (!isInside(root, real)) return false;
    if (kind === "any") return true;
    const info = statSync(real);
    return kind === "file" ? info.isFile() : info.isDirectory();
  } catch {
    return false;
  }
}

function serverProblem(root: string, server: PluginMcpServer): string | null {
  if (server.type !== "stdio") return null;
  if (server.command.startsWith("./") && !containedPath(root, server.command, "file"))
    return `command ${server.command} is not a file inside the plugin`;
  const cwd = server.cwd;
  if (cwd === undefined || cwd.startsWith("${PLUGIN_DATA}")) return null;
  const relative = cwd.startsWith("${PLUGIN_ROOT}")
    ? `.${cwd.slice("${PLUGIN_ROOT}".length)}`
    : cwd;
  return containedPath(root, relative === "." ? "./" : relative, "directory")
    ? null
    : `cwd ${cwd} is not a directory inside the plugin`;
}

/** 读一个插件目录(规范 §5–§7)。清单不合格整个拒绝;组件按规范的粒度跳过并记下原因。 */
export function loadPlugin(dir: string, options: LoadOptions = {}): LoadResult {
  let root: string;
  try {
    root = realpathSync(dir);
  } catch {
    return { ok: false, error: `Not a directory: ${dir}` };
  }
  const manifestAt = locate(root, "plugin.json", "file");
  if (manifestAt === "absent") return { ok: false, error: "plugin.json is missing." };
  if (manifestAt === "invalid")
    return { ok: false, error: "plugin.json is not a regular file inside the plugin." };
  const parsed = parseManifest(readFileSync(manifestAt.path, "utf8"));
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const { manifest } = parsed;
  const issues: string[] = [...parsed.warnings];

  const skills: SkillInfo[] = [];
  const skillsAt = locate(root, "skills", "directory");
  if (skillsAt === "invalid")
    issues.push("skills is not a directory inside the plugin; skills are disabled.");
  else if (skillsAt !== "absent")
    for (const entry of readdirSync(skillsAt.path).sort()) {
      const file = locate(root, `skills/${entry}/SKILL.md`, "file");
      if (file === "absent") continue;
      if (file === "invalid") {
        issues.push(
          `Skill ${entry}: SKILL.md is not a regular file inside the plugin; it is skipped.`,
        );
        continue;
      }
      const skill = parseSkillFile(readFileSync(file.path, "utf8"), entry);
      if (skill.ok) skills.push(skill.skill);
      else issues.push(`Skill ${entry}: ${skill.error} It is skipped.`);
    }

  const servers: PluginMcpServer[] = [];
  const mcpAt = locate(root, "mcp.json", "file");
  if (mcpAt === "invalid")
    issues.push("mcp.json is not a regular file inside the plugin; MCP is disabled.");
  else if (mcpAt !== "absent") {
    const mcp = parseMcpConfig(readFileSync(mcpAt.path, "utf8"), manifest.specVersion, {
      allowAbsoluteCommand: options.manual === true,
    });
    if (!mcp.ok) issues.push(`${mcp.error} MCP is disabled.`);
    else {
      for (const issue of mcp.issues)
        issues.push(`MCP server ${issue.server}: ${issue.message}; it is skipped.`);
      for (const server of mcp.servers) {
        const problem = serverProblem(root, server);
        if (problem === null) servers.push(server);
        else issues.push(`MCP server ${server.name}: ${problem}; it is skipped.`);
      }
    }
  }

  const hooks: HookHandler[] = [];
  const hooksAt = locate(root, "hooks.json", "file");
  if (hooksAt === "invalid")
    issues.push("hooks.json is not a regular file inside the plugin; hooks are disabled.");
  else if (hooksAt !== "absent") {
    const parsedHooks = parseHooksConfig(readFileSync(hooksAt.path, "utf8"), manifest.specVersion);
    if (!parsedHooks.ok) issues.push(`${parsedHooks.error} Hooks are disabled.`);
    else {
      issues.push(...parsedHooks.issues);
      for (const hook of parsedHooks.handlers) {
        if (hook.command.startsWith("./") && !containedPath(root, hook.command, "file"))
          issues.push(
            `Hook ${hook.event}: command ${hook.command} is not a file inside the plugin; it is skipped.`,
          );
        else hooks.push(hook);
      }
    }
  }

  return { ok: true, plugin: { root, manifest, servers, skills, hooks, issues } };
}
