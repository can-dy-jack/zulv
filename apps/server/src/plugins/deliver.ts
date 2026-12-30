import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { launchSpec } from "@zulv/provider-core/server/launch";
import {
  cpSync,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { SessionExtras } from "@zulv/provider-core/server/adapter";
import { isFactoryTarget } from "@zulv/usage/server";
import { OPENCODE_V1_PLUGIN_SOURCE, shellQuote } from "./bridge.ts";
import type { CodexLaunch, CodexTrust } from "./codexTrust.ts";
import type { LoadedPlugin } from "./loader.ts";

// 按 agent 把插件的技能和 PreToolUse / PostToolUse 交给它(design.md §2、agents.md)。MCP 不在这里:
// 所有 agent 都走 ACP 的 mcpServers(或 pi 的扩展)。一个 agent 一段,按 Provider 预设(实例的 base)认。

/** 原生格式的 id(`@zulv/plugins` 的 `bridgeFormats/`)。 */
export type BridgeFormatId =
  | "claude"
  | "codex"
  | "pi"
  | "omp"
  | "opencode"
  | "kilo"
  | "deepseek"
  | "droid";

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
  /** 起桥接的 Node 程序和脚本路径(droid 的 `--settings` 命令要按自己的平台拼引号)。 */
  readonly execPath: string;
  readonly bridgeScript: string;
  /** pi 的 hook 扩展文件(`-e` 加载)。 */
  readonly piExtension: () => string;
  /** opencode 2.x 的 hook 插件目录。 */
  readonly opencodePlugin: () => string;
  /** DeepSeek Harness 的 hook 插件文件(Cordis 插件)。 */
  readonly deepseekPlugin: () => string;
  /** agent 自己报的版本(健康检查时记下的);不知道是 null。 */
  readonly version: string | null;
  /** 生成物的存放根目录(`<插件根>/staged`)。 */
  readonly stagedRoot: string;
  /** 这个 agent 的启动命令(Codex 要用同一个 codex-acp 问信任哈希)。 */
  readonly launch: () => CodexLaunch | null;
  readonly codexTrust: CodexTrust;
}

export interface AgentDelivery {
  /** 技能按 agent 自己的方式加载:这个 agent 不用 zulv 的 `skill` 工具。 */
  readonly nativeSkills: boolean;
  /** 桥接交过来的输入是哪种原生格式。 */
  readonly format?: BridgeFormatId;
  readonly extras: (input: DeliveryInput) => Promise<SessionExtras | undefined>;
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
  async extras(input) {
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

/**
 * Codex 的技能:复制(不能链接:链出去的技能 codex-acp 不列)到 `<staged>/codex/<哈希>/.agents/skills/<技能>/`,
 * 经 ACP 的 `additionalDirectories` 传(codex-acp 把每个目录的 `.agents/skills` 当技能根)。这个目录会被 Codex
 * 当成可写、受信任的工作区,所以只放副本。按插件集合的内容命名,接回会话时路径不变。同名技能先到的留着。
 */
function codexSkillRoot(stagedRoot: string, plugins: DeliveryInput["plugins"]): string | null {
  const withSkills = plugins.filter(({ plugin }) => plugin.skills.length > 0);
  if (withSkills.length === 0) return null;
  const hash = createHash("sha256")
    .update(JSON.stringify(withSkills.map(({ name, hash }) => [name, hash])))
    .digest("hex")
    .slice(0, 16);
  const dir = join(stagedRoot, "codex", hash);
  if (existsSync(join(dir, ".agents", "skills"))) return dir;
  const temp = `${dir}.${process.pid}.tmp`;
  rmSync(temp, { recursive: true, force: true });
  const seen = new Set<string>();
  for (const { plugin } of withSkills)
    for (const skill of plugin.skills) {
      if (seen.has(skill.name)) continue;
      seen.add(skill.name);
      cpSync(join(plugin.root, "skills", skill.name), join(temp, ".agents", "skills", skill.name), {
        recursive: true,
      });
    }
  try {
    renameSync(temp, dir);
  } catch {
    rmSync(temp, { recursive: true, force: true });
  }
  return dir;
}

/**
 * Codex(codex-acp):技能见 `codexSkillRoot`;PreToolUse / PostToolUse / PermissionRequest 放进 `CODEX_CONFIG`
 * 环境变量(codex-acp 转成会话级配置),连同信任哈希(`codexTrust.ts`)。规范的 allow 只能经 PermissionRequest 给。
 */
const codex: AgentDelivery = {
  nativeSkills: true,
  format: "codex",
  async extras(input) {
    const skillRoot = codexSkillRoot(input.stagedRoot, input.plugins);
    let env: Record<string, string> = {};
    const launch = input.launch();
    if (input.toolHooks && launch !== null) {
      const bridge = [{ hooks: [{ type: "command", command: input.bridgeCommand, timeout: 75 }] }];
      try {
        const config = await input.codexTrust.config(
          launch,
          { PreToolUse: bridge, PostToolUse: bridge, PermissionRequest: bridge },
          input.bridgeCommand,
        );
        env = { ...input.hookEnv(), CODEX_CONFIG: JSON.stringify(config) };
      } catch (error) {
        console.warn("Codex hooks are unavailable for this session", error);
      }
    }
    if (skillRoot === null && Object.keys(env).length === 0) return undefined;
    return {
      ...(skillRoot === null ? {} : { additionalDirectories: [skillRoot] }),
      ...(Object.keys(env).length === 0 ? {} : { env }),
    };
  },
};

/** Qoder 的插件壳:`.qoder-plugin/plugin.json`,`skills` 链到副本(研究记录 g3 §2D:`--plugin-dir` 认这个布局)。 */
function qoderShim(
  stagedRoot: string,
  name: string,
  hash: string,
  write: (temp: string) => void,
): string {
  const dir = join(stagedRoot, "qoder", `${name}-${hash.slice(0, 12)}`);
  if (existsSync(join(dir, ".qoder-plugin", "plugin.json"))) return dir;
  const temp = `${dir}.${process.pid}.tmp`;
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(join(temp, ".qoder-plugin"), { recursive: true });
  write(temp);
  try {
    renameSync(temp, dir);
  } catch {
    rmSync(temp, { recursive: true, force: true });
  }
  return dir;
}

/**
 * Qoder CLI(和国内版 qoderclicn):hooks 协议和工具名都和 Claude 一样(研究记录 g3 §2C),桥接用 Claude 的格式。
 * 每个有技能的插件一个壳(技能名带插件名的命名空间),工具 hooks 放在一个只有 `hooks/hooks.json` 的壳里;
 * 每个壳一个 `--plugin-dir`。插件和 `--plugin-dir` 带的 hook 不要求信任工作区。
 */
const qoder: AgentDelivery = {
  nativeSkills: true,
  format: "claude",
  async extras(input) {
    const dirs = input.plugins
      .filter(({ plugin }) => plugin.skills.length > 0)
      .map(({ name, hash, plugin }) =>
        qoderShim(input.stagedRoot, name, hash, (temp) => {
          writeFileSync(
            join(temp, ".qoder-plugin", "plugin.json"),
            `${JSON.stringify({ name: claudePluginName(name), version: plugin.manifest.version ?? "0.0.0" }, null, 2)}\n`,
          );
          symlinkSync(
            join(plugin.root, "skills"),
            join(temp, "skills"),
            process.platform === "win32" ? "junction" : "dir",
          );
        }),
      );
    if (input.toolHooks) {
      const bridge = [{ hooks: [{ type: "command", command: input.bridgeCommand, timeout: 75 }] }];
      const hooks = {
        hooks: { PreToolUse: bridge, PostToolUse: bridge, PostToolUseFailure: bridge },
      };
      const hash = createHash("sha256").update(JSON.stringify(hooks)).digest("hex");
      dirs.push(
        qoderShim(input.stagedRoot, "zulv-hooks", hash, (temp) => {
          writeFileSync(
            join(temp, ".qoder-plugin", "plugin.json"),
            `${JSON.stringify({ name: "zulv-hooks", version: "1.0.0" }, null, 2)}\n`,
          );
          mkdirSync(join(temp, "hooks"));
          writeFileSync(join(temp, "hooks", "hooks.json"), `${JSON.stringify(hooks, null, 2)}\n`);
        }),
      );
    }
    if (dirs.length === 0) return undefined;
    return {
      args: dirs.flatMap((dir) => ["--plugin-dir", dir]),
      ...(input.toolHooks ? { env: input.hookEnv() } : {}),
    };
  },
};

/** cmd.exe 里一个参数(Windows 的 droid 用 cmd.exe 跑 hook,POSIX 的单引号不认)。 */
const cmdQuote = (text: string): string =>
  /^[A-Za-z0-9_./:@=-]+$/.test(text) ? text : `"${text.replaceAll('"', '""')}"`;

/** hooks 的投递在 1.42.0 上核对过;更老的和读不出版本的都不接,免得给不认识的进程塞配置。 */
function droidHooksSupported(version: string | null): boolean {
  const match = /^v?(\d+)\.(\d+)/.exec(version ?? "");
  if (match === null) return false;
  const major = Number(match[1]);
  return major > 1 || (major === 1 && Number(match[2]) >= 42);
}

/**
 * droid 每次会话的 `--settings` 运行时配置文件(Runtime 级,优先于项目 `.factory/` 的开关,项目关不掉)。
 * 内容只有桥接的 hooks,按内容哈希命名,内容变了换新文件,还开着的会话不受影响。
 */
function droidHookSettings(input: DeliveryInput): string {
  const command =
    process.platform === "win32"
      ? `${cmdQuote(input.execPath)} ${cmdQuote(input.bridgeScript)}`
      : `${shellQuote(input.execPath)} ${shellQuote(input.bridgeScript)}`;
  const hooks = {
    hooks: {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 75 }] }],
      PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command, timeout: 75 }] }],
    },
  };
  const dir = join(input.stagedRoot, "droid");
  const file = join(
    dir,
    `hook-settings-${createHash("sha256").update(JSON.stringify(hooks)).digest("hex").slice(0, 16)}.json`,
  );
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(hooks, null, 2)}\n`);
    try {
      renameSync(temp, file);
    } catch {
      // 并发起的会话先建好了
      rmSync(temp, { recursive: true, force: true });
    }
  }
  return file;
}

/**
 * Factory Droid:技能没有原生的加载通道(它自己的插件体系不经 ACP 传),走 zulv 的 `skill` MCP 工具;
 * 工具 hooks 写进每次会话的 `--settings` 配置文件(1.42.0 实测:匹配 `*` 的 PreToolUse / PostToolUse 都
 * 触发,`permissionDecision: "deny"` 拦下调用、PostToolUse 的 `additionalContext` 进模型、失败的调用不发
 * PostToolUse、hook 进程继承会话的环境变量,子 agent 里的调用也在同一个文件上)。
 */
const droid: AgentDelivery = {
  nativeSkills: false,
  format: "droid",
  async extras(input) {
    if (!input.toolHooks) return undefined;
    if (!droidHooksSupported(input.version ?? (await versionOf(input.launch())))) return undefined;
    return { args: ["--settings", droidHookSettings(input)], env: input.hookEnv() };
  },
};

/** 命令行实例(没有预设)按程序名认是哪个 agent;认不出就用预设名。 */
const COMMAND_PRESETS: Readonly<Record<string, string>> = {
  "claude-agent-acp": "claude",
  "codex-acp": "codex",
  pi: "pi",
  omp: "omp",
  opencode: "opencode",
  kilo: "kilo",
  "deepseek-acp": "deepseek",
};

function presetOf(preset: string, command: ReadonlyArray<string>): string {
  const name = (command[0]?.split(/[\\/]/).pop() ?? "")
    .toLowerCase()
    .replace(/\.(exe|cmd|js)$/, "");
  return COMMAND_PRESETS[name] ?? preset;
}

/** Qoder 的 Registry 条目或命令行实例(和用量那边的 `isQoderTarget` 同一个认法)。 */
const isQoder = (preset: string, command: ReadonlyArray<string>): boolean => {
  if (preset.toLowerCase().includes("qoder")) return true;
  const first = command[0]?.split(/[\\/]/).pop()?.toLowerCase() ?? "";
  return /^qodercli(cn)?(\.exe|\.js)?$/.test(first);
};

/** Factory Droid 的内置预设、Registry 条目或命令行实例(和用量那边的 `isFactoryTarget` 同一个认法,npx 起的也认)。 */
const isDroid = (preset: string, command: ReadonlyArray<string>): boolean =>
  isFactoryTarget({ agentId: preset, provider: preset, command });

/**
 * pi:每个技能一个 `--skill <副本里的技能目录>`;工具 hooks 用 zulv 的扩展(`-e`,`tool_call` 拦、`tool_result`
 * 在结果后面接上下文)。pi 没有权限确认,allow 不用做什么。
 */
const pi: AgentDelivery = {
  nativeSkills: true,
  format: "pi",
  async extras(input) {
    const skills = input.plugins.flatMap(({ plugin }) =>
      plugin.skills.flatMap((skill) => ["--skill", join(plugin.root, "skills", skill.name)]),
    );
    const args = [...skills, ...(input.toolHooks ? ["-e", input.piExtension()] : [])];
    if (args.length === 0) return undefined;
    return { args, ...(input.toolHooks ? { env: input.hookEnv() } : {}) };
  },
};

/**
 * omp(pi 的分支):技能同 pi(`--skill`);工具 hooks 用同一个扩展(扩展 API 一样)。omp 的扩展处理器默认 30 秒超时,
 * 比 zulv 的处理器上限短,用 `--config` 覆盖层调到 75 秒。扩展不能放行(权限另算),allow 只是不拦。
 */
const omp: AgentDelivery = {
  nativeSkills: true,
  format: "omp",
  async extras(input) {
    const skills = input.plugins.flatMap(({ plugin }) =>
      plugin.skills.flatMap((skill) => ["--skill", join(plugin.root, "skills", skill.name)]),
    );
    const hooks = input.toolHooks
      ? ["-e", input.piExtension(), "--config", ompTimeoutOverlay(input.stagedRoot)]
      : [];
    const args = [...skills, ...hooks];
    if (args.length === 0) return undefined;
    return { args, ...(input.toolHooks ? { env: input.hookEnv() } : {}) };
  },
};

function ompTimeoutOverlay(stagedRoot: string): string {
  const file = join(stagedRoot, "omp", "hook-timeouts.yml");
  if (!existsSync(file)) {
    mkdirSync(join(stagedRoot, "omp"), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(
      temp,
      "# Generated by zulv: plugin hooks may take up to 60 s.\nextensionHandlers:\n  toolCallTimeoutMs: 75000\n",
    );
    renameSync(temp, file);
  }
  return file;
}

const versions = new Map<string, Promise<string | null>>();

/**
 * 健康检查还没读到版本时(服务端刚重启、接回的对话先开了会话),问一下程序自己:`<命令> --version`,
 * 按启动命令缓存。读不出来是 null。
 */
function versionOf(launch: CodexLaunch | null): Promise<string | null> {
  if (launch === null) return Promise.resolve(null);
  let pending = versions.get(launch.key);
  if (pending === undefined) {
    const env = { ...process.env, ...launch.env };
    const spec = launchSpec(launch.command, ["--version"], { env });
    pending = new Promise((resolve) => {
      execFile(
        spec.command,
        [...spec.args],
        { env, timeout: 15_000, shell: spec.shell === true, windowsHide: true },
        (error, stdout) =>
          resolve(error === null ? (/\d+\.\d+[^\s]*/.exec(stdout)?.[0] ?? null) : null),
      );
    });
    versions.set(launch.key, pending);
  }
  return pending;
}

/** 用户自己设的 `OPENCODE_CONFIG_CONTENT`:我们的 `skills` / `plugins` 接在它后面(2.x 合并时数组相加)。 */
export function mergeOpencodeConfig(
  user: string | undefined,
  extra: { readonly skills: ReadonlyArray<string>; readonly plugins: ReadonlyArray<string> },
): Record<string, unknown> {
  let base: Record<string, unknown> = {};
  if (user !== undefined && user.trim() !== "")
    try {
      const parsed = JSON.parse(user) as unknown;
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed))
        base = parsed as Record<string, unknown>;
    } catch {
      // 不是 JSON 的值 opencode 自己也读不了
    }
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  return {
    ...base,
    ...(extra.skills.length === 0 ? {} : { skills: [...list(base.skills), ...extra.skills] }),
    ...(extra.plugins.length === 0 ? {} : { plugins: [...list(base.plugins), ...extra.plugins] }),
  };
}

/**
 * opencode 2.x:技能和 hook 插件都写进 `OPENCODE_CONFIG_CONTENT`(会和用户、项目的配置合并;不用
 * `OPENCODE_CONFIG_DIR`,它会替换整个全局配置目录)。1.x 的配置格式不同(而且本机没装,没实测),不接。
 */
const opencode: AgentDelivery = {
  nativeSkills: true,
  format: "opencode",
  async extras(input) {
    const major = Number.parseInt(input.version ?? (await versionOf(input.launch())) ?? "", 10);
    if (!(major >= 2)) return undefined;
    const skills = input.plugins.flatMap(({ plugin }) =>
      plugin.skills.map((skill) => join(plugin.root, "skills", skill.name)),
    );
    const plugins = input.toolHooks ? [input.opencodePlugin()] : [];
    if (skills.length === 0 && plugins.length === 0) return undefined;
    const user = input.launch()?.env.OPENCODE_CONFIG_CONTENT ?? process.env.OPENCODE_CONFIG_CONTENT;
    return {
      env: {
        ...(input.toolHooks ? input.hookEnv() : {}),
        OPENCODE_CONFIG_CONTENT: JSON.stringify(mergeOpencodeConfig(user, { skills, plugins })),
      },
    };
  },
};

/**
 * Kilo(opencode 1.x 的分支):`KILO_CONFIG_DIR` 指向 zulv 生成的配置目录(1.x 这个变量是追加一个配置目录,
 * 不替换用户的),里面 `skills/<技能>/` 是副本、`plugin/zulv-hooks.js` 是 hook 插件。内联的 `skills.paths`
 * 会盖掉用户自己的列表,不能用。Kilo 会往这个目录里写 `.gitignore`,所以每组插件一个可写的目录。
 * 用户自己设了 `KILO_CONFIG_DIR` 就不接(只能有一个)。没有 allow(`permission.ask` 从不触发)。
 */
export const kilo: AgentDelivery = {
  nativeSkills: true,
  format: "kilo",
  async extras(input) {
    const launch = input.launch();
    if ((launch?.env.KILO_CONFIG_DIR ?? process.env.KILO_CONFIG_DIR) !== undefined) {
      console.warn(
        "KILO_CONFIG_DIR is already set; zulv's plugin skills and hooks are not added to Kilo",
      );
      return undefined;
    }
    const withSkills = input.plugins.filter(({ plugin }) => plugin.skills.length > 0);
    if (withSkills.length === 0 && !input.toolHooks) return undefined;
    const hash = createHash("sha256")
      .update(
        JSON.stringify([
          withSkills.map(({ name, hash }) => [name, hash]),
          input.toolHooks,
          OPENCODE_V1_PLUGIN_SOURCE,
        ]),
      )
      .digest("hex")
      .slice(0, 16);
    const dir = join(input.stagedRoot, "kilo", hash);
    if (!existsSync(join(dir, ".zulv-ready"))) {
      const seen = new Set<string>();
      for (const { plugin } of withSkills)
        for (const skill of plugin.skills) {
          if (seen.has(skill.name)) continue;
          seen.add(skill.name);
          cpSync(join(plugin.root, "skills", skill.name), join(dir, "skills", skill.name), {
            recursive: true,
          });
        }
      if (input.toolHooks) {
        mkdirSync(join(dir, "plugin"), { recursive: true });
        writeFileSync(join(dir, "plugin", "zulv-hooks.js"), OPENCODE_V1_PLUGIN_SOURCE);
      }
      writeFileSync(join(dir, ".zulv-ready"), "");
    }
    return { env: { ...(input.toolHooks ? input.hookEnv() : {}), KILO_CONFIG_DIR: dir } };
  },
};

/** 用户自己设的 `DEEPSEEK_ACP_PLUGINS`(JSON 数组):我们的几行接在后面;不是数组就当没设(deepseek-acp 自己也不认)。 */
export function mergeDeepseekPlugins(
  user: string | undefined,
  rows: ReadonlyArray<Record<string, unknown>>,
): unknown[] {
  let base: unknown[] = [];
  if (user !== undefined && user.trim() !== "")
    try {
      const parsed = JSON.parse(user) as unknown;
      if (Array.isArray(parsed)) base = parsed;
    } catch {
      // 不合法的值 deepseek-acp 只告警、不挂
    }
  return [...base, ...rows];
}

/**
 * DeepSeek Harness(deepseek-acp):`DEEPSEEK_ACP_PLUGINS` 挂两种 Cordis 插件(研究记录 g6 §1)。技能是再挂一份
 * 它自带的 `dsh-skill-filesystem`,只看各插件的 `skills/`(`includeDefaultRoots: false`,不重复列用户自己的);
 * 工具 hooks 是 zulv 的插件(`bridge.ts` 的 `writeDeepseekPlugin`)。权限确认在工具里面(沙箱升级),
 * allow 只是不拦。不认 `additionalDirectories`。
 */
const deepseek: AgentDelivery = {
  nativeSkills: true,
  format: "deepseek",
  async extras(input) {
    const skillDirs = input.plugins
      .filter(({ plugin }) => plugin.skills.length > 0)
      .map(({ plugin }) => join(plugin.root, "skills"));
    const rows: Array<Record<string, unknown>> = [];
    if (skillDirs.length > 0)
      rows.push({
        name: "@deepseek-ai/dsh-skill-filesystem",
        config: { providerName: "zulv", includeDefaultRoots: false, customSkillDirs: skillDirs },
      });
    if (input.toolHooks) rows.push({ name: input.deepseekPlugin() });
    if (rows.length === 0) return undefined;
    const user = input.launch()?.env.DEEPSEEK_ACP_PLUGINS ?? process.env.DEEPSEEK_ACP_PLUGINS;
    return {
      env: {
        ...(input.toolHooks ? input.hookEnv() : {}),
        DEEPSEEK_ACP_PLUGINS: JSON.stringify(mergeDeepseekPlugins(user, rows)),
      },
    };
  },
};

/** 这个 Provider 预设(实例的 base,没有就是自己的 id)怎么接插件;没写的只有 MCP、`skill` 工具和三个 zulv 事件。 */
export function deliveryFor(
  preset: string,
  command: ReadonlyArray<string> = [],
): AgentDelivery | undefined {
  if (isQoder(preset, command)) return qoder;
  if (isDroid(preset, command)) return droid;
  switch (presetOf(preset, command)) {
    case "claude":
    case "claude-acp":
      return claude;
    case "codex":
    case "codex-acp":
      return codex;
    case "pi":
      return pi;
    case "omp":
      return omp;
    case "opencode":
    case "opencode-v2":
      return opencode;
    case "deepseek":
    case "deepseek-acp":
      return deepseek;
    // Kilo:写好了但没实测(本机没登录,回合跑不起来),实测通过前不接;接的时候把这一行打开
    // case "kilo":
    //   return kilo;
    default:
      return undefined;
  }
}
