import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionExtras } from "@zulv/provider-core/server/adapter";
import type { LoadedPlugin } from "./loader.ts";

// 按 agent 把插件的技能和 PreToolUse / PostToolUse 交给它(design.md §2、agents.md)。MCP 不在这里:
// 所有 agent 都走 ACP 的 mcpServers(或 pi 的扩展)。一个 agent 一段,按 Provider 预设(实例的 base)认。

/** 原生格式的 id(`@zulv/plugins` 的 `bridgeFormats/`)。 */
export type BridgeFormatId = "claude";

export interface DeliveryInput {
  /** 这个项目里开着的插件。 */
  readonly plugins: ReadonlyArray<{
    readonly name: string;
    readonly hash: string;
    readonly plugin: LoadedPlugin;
  }>;
  /** 有 PreToolUse / PostToolUse 处理器,而且回环接口可用;这时 `hookEnv` 给桥接用的环境变量。 */
  readonly toolHooks: boolean;
  readonly hookEnv: () => Readonly<Record<string, string>>;
  /** 起桥接的命令行(一行 shell:Node 加脚本路径)。 */
  readonly bridgeCommand: string;
  /** 生成物的存放根目录(`<插件根>/staged`)。 */
  readonly stagedRoot: string;
}

export interface AgentDelivery {
  /** 技能按 agent 自己的方式加载:这个 agent 不用 zulv 的 `skill` 工具。 */
  readonly nativeSkills: boolean;
  /** 桥接交过来的输入是哪种原生格式。 */
  readonly format?: BridgeFormatId;
  readonly extras: (input: DeliveryInput) => SessionExtras | undefined;
}

/** Claude 插件名:小写字母数字和 `-`。 */
const claudePluginName = (name: string): string =>
  `zulv-${name.replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-")}`;

/**
 * Claude 的技能壳插件:只有 `.claude-plugin/plugin.json` 和指向副本里 `skills/` 的链接(研究记录 g1 §B 实测
 * 能列出,链接出去的技能也认)。按插件内容哈希命名,内容变了换新目录,还开着的会话不受影响。
 */
function claudeSkillShim(
  stagedRoot: string,
  name: string,
  hash: string,
  plugin: LoadedPlugin,
): string {
  const dir = join(stagedRoot, "claude", `${name}-${hash.slice(0, 12)}`);
  if (existsSync(join(dir, ".claude-plugin", "plugin.json"))) return dir;
  const temp = `${dir}.${process.pid}.tmp`;
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(join(temp, ".claude-plugin"), { recursive: true });
  writeFileSync(
    join(temp, ".claude-plugin", "plugin.json"),
    `${JSON.stringify(
      {
        name: claudePluginName(name),
        ...(plugin.manifest.description === undefined
          ? {}
          : { description: plugin.manifest.description }),
      },
      null,
      2,
    )}\n`,
  );
  // Windows 上目录链接用 junction,不要管理员权限
  symlinkSync(
    join(plugin.root, "skills"),
    join(temp, "skills"),
    process.platform === "win32" ? "junction" : "dir",
  );
  try {
    renameSync(temp, dir);
  } catch {
    // 并发起的会话先建好了
    rmSync(temp, { recursive: true, force: true });
  }
  return dir;
}

/**
 * Claude Code(claude-agent-acp):技能用壳插件,经 `_meta.claudeCode.options.plugins` 传;
 * PreToolUse / PostToolUse / PostToolUseFailure 写进 `_meta.claudeCode.options.settings.hooks`,命令是桥接
 * (agent.md 第一批)。hook 进程继承 agent 的环境,桥接的地址和令牌放在会话的环境变量里。
 */
const claude: AgentDelivery = {
  nativeSkills: true,
  format: "claude",
  extras(input) {
    const shims = input.plugins
      .filter(({ plugin }) => plugin.skills.length > 0)
      .map(({ name, hash, plugin }) => ({
        type: "local",
        path: claudeSkillShim(input.stagedRoot, name, hash, plugin),
      }));
    // 超时比 zulv 的处理器上限(60 秒)长一点:由 zulv 判超时,Claude 不先把桥接杀掉
    const bridge = [{ hooks: [{ type: "command", command: input.bridgeCommand, timeout: 75 }] }];
    const options = {
      ...(shims.length === 0 ? {} : { plugins: shims }),
      ...(input.toolHooks
        ? {
            settings: {
              hooks: { PreToolUse: bridge, PostToolUse: bridge, PostToolUseFailure: bridge },
            },
          }
        : {}),
    };
    if (Object.keys(options).length === 0) return undefined;
    return {
      meta: { claudeCode: { options } },
      ...(input.toolHooks ? { env: input.hookEnv() } : {}),
    };
  },
};

/** 这个 Provider 预设(实例的 base,没有就是自己的 id)怎么接插件;没写的只有 MCP、`skill` 工具和三个 zulv 事件。 */
export function deliveryFor(preset: string): AgentDelivery | undefined {
  switch (preset) {
    case "claude":
    case "claude-acp":
      return claude;
    default:
      return undefined;
  }
}
