import type { PluginEffect, PluginInfo, PluginKeyValue } from "@zulv/contracts";
import { ENV_NAME_PATTERN, type EnvRow } from "./addProvider.ts";

/** 参数输入框:一行一个参数,空行不算。 */
export const argsFromText = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

export const argsToText = (args: ReadonlyArray<string>): string => args.join("\n");

/** 一个参数在命令行里怎么显示:有空白或引号就加引号(只是给人看,不会拿去执行)。 */
const shownArg = (arg: string): string =>
  arg === "" || /[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg;

/** 安装确认里的一行:命令连参数,或地址。 */
export const effectText = (effect: PluginEffect): string =>
  effect.kind === "url" ? effect.url : [effect.command, ...effect.args].map(shownArg).join(" ");

/** `mcp:<服务>` / `hook:<事件>` 拆成种类和名字。 */
export const effectSource = (
  effect: PluginEffect,
): { readonly kind: "mcp" | "hook"; readonly name: string } => {
  const [kind, ...rest] = effect.source.split(":");
  return { kind: kind === "hook" ? "hook" : "mcp", name: rest.join(":") };
};

export type ProjectMode = "inherit" | "on" | "off";

/** 插件在某个项目里的设置:跟随全局,或单独开 / 关。 */
export const projectModeOf = (plugin: PluginInfo, projectId: string): ProjectMode => {
  const override = plugin.projects.find((item) => item.projectId === projectId);
  return override === undefined ? "inherit" : override.enabled ? "on" : "off";
};

/** 插件在某个项目里实际开没开。 */
export const enabledIn = (plugin: PluginInfo, projectId: string): boolean => {
  const mode = projectModeOf(plugin, projectId);
  return mode === "inherit" ? plugin.enabled : mode === "on";
};

/** 列表顺序:内置的在最前,其余按显示名。 */
export const sortPlugins = (plugins: ReadonlyArray<PluginInfo>): PluginInfo[] =>
  [...plugins].sort((a, b) => {
    const builtin = Number(b.origin.kind === "builtin") - Number(a.origin.kind === "builtin");
    return builtin !== 0 ? builtin : a.title.localeCompare(b.title);
  });

/** 手动添加的服务名(和服务端 `MANUAL_SERVER_NAME` 一致)。 */
export const isValidManualName = (name: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/.test(name);

const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export type PairsCheck =
  | { readonly ok: true; readonly pairs: PluginKeyValue[] }
  | { readonly ok: false; readonly error: "invalidName" | "duplicate"; readonly name: string };

/**
 * 编辑器里的行 → 要保存的键值:空名字的行丢掉;环境变量名按 shell 的规则,请求头名按 HTTP 的规则
 * (不分大小写判重)。PLUGIN_ROOT / PLUGIN_DATA 由 zulv 设,不能改。
 */
export function checkPairs(rows: ReadonlyArray<EnvRow>, kind: "env" | "headers"): PairsCheck {
  const pairs: PluginKeyValue[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const name = row.name.trim();
    if (name === "") continue;
    const valid =
      kind === "env"
        ? ENV_NAME_PATTERN.test(name) && name !== "PLUGIN_ROOT" && name !== "PLUGIN_DATA"
        : HEADER_NAME.test(name) && !/[\r\n]/.test(row.value);
    if (!valid) return { ok: false, error: "invalidName", name };
    const key = kind === "env" ? name : name.toLowerCase();
    if (seen.has(key)) return { ok: false, error: "duplicate", name };
    seen.add(key);
    pairs.push({ name, value: row.value });
  }
  return { ok: true, pairs };
}
