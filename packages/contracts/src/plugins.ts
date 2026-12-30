import * as Schema from "effect/Schema";

// 插件(Agent Plugins 1.0.0 / 1.1.0,见 plan/plugins/design.md)。装在服务端那台电脑上,
// 由 zulv 按每个 agent 能接受的方式投递;安装、启用、配置都要 admin。

/** 从哪里装:服务端那台电脑上的目录、Git 仓库(固定到读取时的提交)或 npm 包(固定到解析出的版本)。 */
export const PluginSource = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("directory"),
    path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  }),
  Schema.Struct({
    kind: Schema.Literal("git"),
    url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
    /** 分支、标签或提交;不写就是远端默认分支。 */
    ref: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    /** 插件在仓库里的子目录(相对仓库根);不写就是仓库根。 */
    subdir: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  }),
  Schema.Struct({
    kind: Schema.Literal("npm"),
    /** 包名,可带作用域(`@acme/plugin`)。 */
    package: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(214)),
    /** 版本、范围或标签;不写就是 `latest`。 */
    version: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
    /** 插件在包里的子目录;不写就是包根。 */
    subdir: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
  }),
]);
export type PluginSource = typeof PluginSource.Type;

/** 插件记下的来源:可装的两种,加上设置里手动添加的 MCP 服务和 zulv 内置的。 */
export type PluginOrigin =
  | PluginSource
  | { readonly kind: "manual" }
  | { readonly kind: "builtin" };

export type PluginMcpTransport = "stdio" | "streamable-http" | "sse";

/** 插件里的一个 MCP 服务。密钥不在这里:`configuredEnv` / `configuredHeaders` 只给用户补过的名字。 */
export interface PluginServerInfo {
  readonly name: string;
  /** 交给 agent 时的服务名(`<插件>_<服务>`,工具名里会带着它)。 */
  readonly deliveredName: string;
  readonly type: PluginMcpTransport;
  readonly command?: string;
  readonly args?: ReadonlyArray<string>;
  readonly url?: string;
  /** 插件自己写的环境变量 / 请求头的名字。 */
  readonly env: ReadonlyArray<string>;
  readonly headers: ReadonlyArray<string>;
  readonly configuredEnv: ReadonlyArray<string>;
  readonly configuredHeaders: ReadonlyArray<string>;
}

export interface PluginSkillInfo {
  readonly name: string;
  readonly description: string;
}

export interface PluginHookInfo {
  readonly event: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

/** 插件会在服务端那台电脑上执行的命令或会连接的地址(安装前给用户确认)。 */
export type PluginEffect =
  | {
      readonly kind: "command";
      /** `mcp:<服务>` 或 `hook:<事件>`。 */
      readonly source: string;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    }
  | { readonly kind: "url"; readonly source: string; readonly url: string };

/** 读出来的插件内容:清单和各组件,以及加载时跳过的东西(英文原因)。 */
export interface PluginContents {
  readonly name: string;
  readonly title: string;
  readonly specVersion: string;
  readonly version?: string;
  readonly description?: string;
  readonly author?: string;
  readonly homepage?: string;
  readonly repository?: string;
  readonly license?: string;
  readonly servers: ReadonlyArray<PluginServerInfo>;
  readonly skills: ReadonlyArray<PluginSkillInfo>;
  readonly hooks: ReadonlyArray<PluginHookInfo>;
  readonly effects: ReadonlyArray<PluginEffect>;
  readonly issues: ReadonlyArray<string>;
}

export interface PluginProjectOverride {
  readonly projectId: string;
  readonly enabled: boolean;
}

/**
 * `ok`:正常;`tampered`:装好后文件被改过(启动会话时发现),已停用,要重新安装;
 * `missing`:存放的副本不见了。
 */
export type PluginStatus = "ok" | "tampered" | "missing";

export interface PluginInfo extends PluginContents {
  readonly origin: PluginOrigin;
  /** 固定到的版本:Git 来源是提交号,npm 来源是 `包名@版本`。 */
  readonly revision?: string;
  readonly contentHash: string;
  /** 全局开关;项目可以单独覆盖(`projects`)。 */
  readonly enabled: boolean;
  /** hook 失败时拒绝这条消息(默认失败放行,规范默认)。 */
  readonly failClosed: boolean;
  /** 这个插件 PreToolUse 返回的 allow 生效(跳过权限确认);默认不生效。 */
  readonly autoApprove: boolean;
  readonly projects: ReadonlyArray<PluginProjectOverride>;
  readonly status: PluginStatus;
  readonly installedAt: string;
  readonly updatedAt: string;
}

/** 一次 hook 调用的记录(每个插件只留最近几十条)。 */
export interface PluginHookRun {
  readonly event: string;
  readonly agentId: string | null;
  readonly threadId: string | null;
  readonly ms: number;
  /** `ok`:成功但不表态;`decision`:给了决定(补充上下文、拒绝、续轮);`failed`:失败(原因在 `detail`)。 */
  readonly outcome: "ok" | "decision" | "failed";
  readonly detail: string | null;
  readonly at: string;
}

export interface PluginList {
  readonly plugins: ReadonlyArray<PluginInfo>;
}

export interface PluginPreview {
  /** 交给 `installPlugin` 的凭据:装的就是这里看到的这一份。30 分钟后作废。 */
  readonly previewId: string;
  readonly contents: PluginContents;
  readonly origin: PluginSource;
  readonly revision?: string;
  readonly contentHash: string;
  /** 已经装了同名插件时:旧版本号,以及会执行的命令或连接的地址变了没有。 */
  readonly replaces: {
    readonly version?: string;
    readonly effectsChanged: boolean;
    readonly sameContent: boolean;
  } | null;
}

export const PluginKeyValue = Schema.Struct({
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  value: Schema.String.check(Schema.isMaxLength(16_384)),
});
export type PluginKeyValue = typeof PluginKeyValue.Type;

/** 用户给某个服务补的环境变量和请求头(多半是密钥,存在 zulv 里,不写进插件)。 */
export interface PluginServerConfig {
  readonly env: ReadonlyArray<PluginKeyValue>;
  readonly headers: ReadonlyArray<PluginKeyValue>;
}

/** 设置里手动添加的一个 MCP 服务;zulv 把它存成一个只有 `mcp.json` 的本地插件。 */
export const ManualMcpServer = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("stdio"),
    command: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
    args: Schema.Array(Schema.String.check(Schema.isMaxLength(16_384))).check(
      Schema.isMaxLength(256),
    ),
  }),
  Schema.Struct({
    type: Schema.Literals(["streamable-http", "sse"]),
    url: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
  }),
]);
export type ManualMcpServer = typeof ManualMcpServer.Type;

/** 手动添加的服务名:字母、数字、`-`、`_`,1–32 个字符。 */
export const MANUAL_SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
