import {
  isRecord,
  isStringArray,
  isValidCommandToken,
  isValidExtensions,
  parseJson,
  specVersionOf,
  type SpecVersion,
} from "./spec.ts";

/** 规范定义的 hook 事件(§7.3)。 */
export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "Stop",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

export interface HookHandler {
  readonly event: HookEvent;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

export type HooksConfigResult =
  | {
      readonly ok: true;
      readonly handlers: ReadonlyArray<HookHandler>;
      /** 被跳过的事件或处理器(§7.3.2 第 3、4 条)。 */
      readonly issues: ReadonlyArray<string>;
    }
  | { readonly ok: false; readonly error: string };

const isHookEvent = (name: string): name is HookEvent =>
  (HOOK_EVENTS as ReadonlyArray<string>).includes(name);

/**
 * 解析 `hooks.json`。1.0.0 没有 hooks:那一版的插件带了这个文件也整个不认。
 * 文件级的违规让这个插件的 hooks 整体停用,单个事件或处理器不合格只跳过它。
 */
export function parseHooksConfig(text: string, pluginVersion: SpecVersion): HooksConfigResult {
  if (pluginVersion === "1.0.0")
    return { ok: false, error: "hooks.json needs Agent Plugins 1.1.0; this plugin targets 1.0.0." };
  const parsed = parseJson(text);
  if (!parsed.ok) return { ok: false, error: `hooks.json is ${parsed.error}` };
  const raw = parsed.value;
  if (!isRecord(raw)) return { ok: false, error: "hooks.json must contain a JSON object." };
  const version = specVersionOf(raw.$schema, "hooks");
  if (version === null)
    return { ok: false, error: "hooks.json has a missing or unsupported $schema." };
  if (version !== pluginVersion)
    return {
      ok: false,
      error: `hooks.json targets Agent Plugins ${version} but plugin.json targets ${pluginVersion}.`,
    };
  const unknown = Object.keys(raw).find((key) => key !== "$schema" && key !== "hooks");
  if (unknown !== undefined)
    return { ok: false, error: `hooks.json has an unknown field "${unknown}".` };
  if (!isRecord(raw.hooks))
    return { ok: false, error: 'hooks.json field "hooks" must be an object.' };
  const handlers: HookHandler[] = [];
  const issues: string[] = [];
  for (const [event, list] of Object.entries(raw.hooks)) {
    if (!isHookEvent(event)) {
      issues.push(`Unknown hook event "${event}" is skipped.`);
      continue;
    }
    if (!Array.isArray(list) || list.length === 0) {
      issues.push(`Hook event "${event}" must be a nonempty array; it is skipped.`);
      continue;
    }
    list.forEach((entry: unknown, index) => {
      const where = `${event}[${index}]`;
      if (!isRecord(entry)) return issues.push(`Hook ${where} must be an object; it is skipped.`);
      const extra = Object.keys(entry).find(
        (key) => !["command", "args", "extensions"].includes(key),
      );
      if (extra !== undefined)
        return issues.push(`Hook ${where} has an unknown field "${extra}"; it is skipped.`);
      if (typeof entry.command !== "string" || !isValidCommandToken(entry.command))
        return issues.push(
          `Hook ${where} command must be one executable name or a ./ path inside the plugin; it is skipped.`,
        );
      if (entry.args !== undefined && !isStringArray(entry.args))
        return issues.push(`Hook ${where} args must be strings; it is skipped.`);
      if (entry.extensions !== undefined && !isValidExtensions(entry.extensions))
        return issues.push(`Hook ${where} has invalid extensions; it is skipped.`);
      handlers.push({
        event,
        command: entry.command,
        args: (entry.args as string[] | undefined) ?? [],
      });
      return undefined;
    });
  }
  return { ok: true, handlers, issues };
}
