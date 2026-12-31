import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { execCommand } from "@zulv/provider-core/server/exec";
import { resolveOnPath } from "@zulv/provider-core/server/launch";
import type {
  AcpRegistryPrepareResult,
  AcpRegistrySource,
  AgentInstallProgress,
  AcpRegistrySearchResult,
  AgentAccount,
  AgentAuthStatus,
  AgentEnv,
  AgentInfo,
  AgentKind,
  AgentList,
  AgentModelState,
  AgentProfile,
  AgentSetup,
  AgentSource,
} from "@zulv/contracts";
import type { ProviderAdapter, ProviderInspection } from "@zulv/provider-core/server/adapter";
import { createAcpAdapter } from "@zulv/provider-acp/server/acpAdapter";
import { droidSessionsDir } from "@zulv/provider-acp/server/acpDroidUsage";
import { writePiMcpExtension } from "@zulv/provider-pi/server/mcpExtension";
import { createPiAdapter } from "@zulv/provider-pi/server/piAdapter";
import { isFactoryTarget, isQoderTarget, type QuotaProbeTarget } from "@zulv/usage/server";
import {
  createAcpRegistry,
  parseBinaryTargets,
  type AcpRegistry,
  type RegistryAgent,
  type RegistryListing,
} from "./acpRegistry.ts";
import { probeProviderAccount } from "./agentAccount.ts";
import {
  createAgentInstaller,
  platformTarget,
  type BinaryTarget,
  type InstallSpec,
  type SetupHint,
} from "./agentInstall.ts";
import {
  DEFAULT_PROFILE,
  isolationInfoOf,
  materializeProfile,
  normalizeProfile,
  parseProfile,
  profileEnvOf,
  profileViewOf,
  removeManagedProfileDir,
} from "./agentProfile.ts";
import { supportsTerminalResume } from "../provider/terminalResume.ts";
import { credentialVerdict, type CredentialCheck } from "./agentCredentials.ts";
import { compareVersions, resolveNpmLatest } from "./agentVersions.ts";
import {
  deleteAgentModels,
  getAgentModelState,
  pickerModels,
  contextWindowOf,
  imageInputOf,
  learnedPlanModeSupport,
  learnedSmartApproveSupport,
  type ModelEnrichment,
} from "./agentModels.ts";
import type { ModelCatalog } from "./modelCatalog.ts";
import { goAllowanceProbeOf, type GoAllowances } from "./goAllowance.ts";
import { modelCostsProbeOf, type ModelCostInfo } from "./modelCosts.ts";
import {
  modelCapabilitiesOf,
  modelExtraCostOf,
  modelFreeOf,
  modelFusionOf,
  modelGrouperOf,
  modelNamerOf,
  modelPlanRulesOf,
  modelPricingOf,
  modelThinkingLevelsOrderOf,
} from "./modelGroups/index.ts";
import { CLAUDE_PACKAGES, CODEX_PACKAGES, type UpgradePackageSpec } from "./packageUpgrade.ts";
import {
  ANTIGRAVITY_PACKAGES,
  COMMANDCODE_PACKAGES,
  DEEPSEEK_PACKAGES,
  DEVIN_PACKAGES,
  DROID_PACKAGES,
  FX_PACKAGES,
  GROK_PACKAGES,
  HERMES_PACKAGES,
  KIRO_PACKAGES,
  OMP_PACKAGES,
  OPENCODE_PACKAGES,
  PI_PACKAGES,
} from "./providerPackages.ts";
import { readBinaryVersion, readDependencyVersion } from "./underlyingVersion.ts";
import { nowIso, type Db } from "../persistence/db.ts";
import { getPromptSuggestions } from "../persistence/settings.ts";

/** 内置 agent 的固定 id;其中 demo 不依赖任何外部命令。 */
export const DEMO_AGENT_ID = "demo";
/** demo 不做健康检查,版本号写在这里。 */
const DEMO_AGENT_VERSION = "0.1.0";

/** 查最新版本去哪里问:npm 包的 `latest` 标签,或 ACP Registry 里的条目。 */
export type LatestSource = { readonly npm: string } | { readonly registry: string };
/** 来源要看已装的版本才能定(同一个 Provider 的不同大版本发布在不同的包里,例如 opencode 1.x 和 2.x)。 */
export type LatestResolver = (current: string | null) => LatestSource | null;
/**
 * 适配器背后真正的程序(Claude Code、Codex CLI):适配器的版本不等于它的版本,
 * 所以检查版本时比的是这个程序,适配器版本另外带着。
 */
export interface UnderlyingSpec {
  /** 适配器依赖里带着这个程序的包。 */
  readonly dependency: string;
  /** 版本写在依赖 package.json 的哪个字段,默认 `version`。 */
  readonly versionField?: string;
  /** 用户用这个环境变量指向了别的可执行文件时,问它自己的版本(适配器也是用这个变量选程序的)。 */
  readonly executableEnv: string;
  /** 这个程序的最新版本去哪里问。 */
  readonly latest: LatestSource;
}
/**
 * 有些 agent 没登录也照样建得起会话(凭据到发第一条消息才用),握手和建会话都分辨不出登录状态,
 * 又没有实现 ACP 的 `auth/status`。这时用它自己的 CLI 问:`<命令> <args>` 的输出交给 `parse`。
 */
export interface AuthProbe {
  readonly args: ReadonlyArray<string>;
  /** 没登录时给用户看的登录命令(在终端里跑)。 */
  readonly login: string;
  /** 认不出来就返回 null(保持握手得到的结论)。 */
  readonly parse: (output: string) => {
    readonly auth: "authenticated" | "unauthenticated";
    readonly account?: AgentAccount;
  } | null;
}
export interface AgentDef {
  readonly id: string;
  readonly name: string;
  readonly kind: AgentKind;
  readonly command: ReadonlyArray<string>;
  /** 内置预设的默认槽(不能改、不能删,只能重置);额外实例和自定义的都是 false。 */
  readonly builtin: boolean;
  readonly source: AgentSource;
  /** `source` 为 builtin 的额外实例所基于的预设 id;默认槽没有。 */
  readonly base?: string;
  /** 用户设的环境变量(启动时追加)。 */
  readonly env: AgentEnv;
  /** 账号目录隔离配置(默认 / zulv 托管目录 / 用户已有目录);省略等同 `{ mode: "default" }`。 */
  readonly profile?: AgentProfile;
  /** 实例标识颜色(`#rrggbb`,数据库存的值);未设置时多实例会在列表里按顺序自动分配。 */
  readonly color?: string;
  /** 用户指定的图标(`brand:<品牌>` 或 PNG 图片的 data URL);没有就按名字和命令自动认。 */
  readonly icon?: string;
  /** 来自 Registry 的固定环境变量,先于用户的 `env`。 */
  readonly baseEnv?: AgentEnv;
  /** 只用 zulv 装的那份,不看 PATH(Registry 来的 agent)。 */
  readonly managedOnly?: boolean;
  /** 设置里没有开关记录时是不是开着:内置的 pi、claude、codex 和 demo 默认开,别的要用户自己打开;自定义的默认开。 */
  readonly enabledByDefault: boolean;
  /** 起标题这类小任务偏好的便宜模型:按顺序用正则匹配 agent 自己模型清单里的 id,命中第一个就用;都没有就用 agent 的默认模型。 */
  readonly titleModels?: ReadonlyArray<RegExp>;
  /** 用模型库补全模型能力时限定在这些厂商(`vendor`)里找(模型 id 本身不带厂商的 agent);没有就在所有厂商里找。 */
  readonly catalogProviders?: ReadonlyArray<string>;
  /** zulv 能替用户装的(固定的 npm 包和版本,装到 zulv 自己的目录);没有就只能用户自己装。 */
  readonly install?: InstallSpec;
  /** 用户自己装时给界面显示的命令和文档。 */
  readonly hint?: SetupHint;
  /** 适配器背后的程序;写了就比它的版本,不比适配器的。 */
  readonly underlying?: UnderlyingSpec;
  /** agent 自己没法可靠报告登录状态时,用它自己的 CLI 查(见 `AuthProbe`)。 */
  readonly authProbe?: AuthProbe;
  /**
   * 没有 `auth/status`、缺凭据也建得起会话的 agent(凭据到发第一个消息才用)按它自己存的凭据判断:
   * 命中任意一条算已登录,一条都没有就是没登录(见 `CredentialCheck`)。
   */
  readonly credentials?: CredentialCheck;
  /** 查最新版本的来源;不写时,有 npm 安装包的用那个包,其余查不了。必须和已装的是同一条版本线,否则比出来的结论没有意义。 */
  readonly latest?: LatestSource | LatestResolver;
  /** 一键升级核对过的包(见 `packageUpgrade.ts`);写了的 Provider 在版本弹窗里算"已验证"。 */
  readonly packages?: ReadonlyArray<UpgradePackageSpec>;
}

/** 一键升级核对过的一个包现在在哪儿(见 `AgentRegistry.packageTargets`)。 */
export interface PackageTarget {
  readonly spec: UpgradePackageSpec;
  /** PATH 上(或环境变量指定的)那个可执行文件的绝对路径;没找到是 null。 */
  readonly command: string | null;
  /** 用的是 zulv 装的那份(升级走 `upgrade`)。 */
  readonly managed: boolean;
  /** zulv 的会话用的就是它。 */
  readonly inUse: boolean;
  /** ACP 适配器自带的那份背后程序的版本(背后程序没被环境变量指定时才有)。 */
  readonly bundled?: string;
  /** 升级时用的环境:服务端自己的,不带实例的环境变量(升级的是整台电脑上的那份)。 */
  readonly env: NodeJS.ProcessEnv;
}

export interface ResolvedAgent {
  readonly agent: AgentDef;
  readonly adapter: ProviderAdapter;
}

/** 会话和编排只依赖这个:按 id 取 agent 和它的适配器、它开着没有,以及没指定时用哪个。 */
export interface AgentResolver {
  get(agentId: string): ResolvedAgent | null;
  isEnabled(agentId: string): boolean;
  defaultId(): string;
}

export interface AddAgentInput {
  readonly source: AgentSource;
  readonly base?: string;
  readonly agentId?: string;
  readonly name?: string;
  readonly kind?: AgentKind;
  readonly command?: string;
  readonly env?: AgentEnv;
  readonly profile?: AgentProfile;
  readonly color?: string;
}

/** 启动一个 Provider 进程要用的东西(登录流程自己 spawn,不经过适配器)。 */
export interface LaunchSpec {
  readonly kind: AgentKind;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** 在当前进程环境之上追加的环境变量。 */
  readonly env: AgentEnv;
  /** 命令和环境变化时会变;用来判断缓存的东西还能不能用。 */
  readonly key: string;
}

export interface ToolInstalls {
  /** `<dir>/<安装键>/<版本>/`。 */
  readonly dir: string;
  /** 还有 Provider 指着的安装键;`versions` 是装好且在用的版本,空的表示这个键下什么都别动。 */
  readonly used: ReadonlyMap<
    string,
    { readonly name: string; readonly versions: ReadonlySet<string> }
  >;
  /** 正在安装或升级。 */
  busy(key: string): boolean;
}

export interface AgentRegistry extends AgentResolver {
  list(): AgentList;
  /** 可用于查询余量/额度的已启用 agent 目标。 */
  quotaTargets(agentId?: string): ReadonlyArray<QuotaProbeTarget>;
  /** 检查版本的对象:设置里列出的、不是 demo 的 agent,和各自查最新版本的来源(没有来源是 null)。 */
  versionTargets(): ReadonlyArray<{
    readonly agentId: string;
    readonly latest: LatestSource | LatestResolver | null;
    /** 比的是适配器背后的程序(版本用 `underlyingVersion` 读),不是 agent 自己报的版本。 */
    readonly underlying?: boolean;
    /** 适配器的 npm 包名(走适配器、且适配器是 npm 包的才有),用来另外查适配器的最新版本。 */
    readonly adapterPackage?: string;
  }>;
  /** 适配器背后那个程序实际会用的版本(读文件,必要时问用户指定的可执行文件);读不出来是 null。 */
  underlyingVersion(agentId: string): Promise<string | null>;
  /** 一键升级核对过的 Provider(预设写了 `packages`)的各个包现在在哪儿;其余的是空数组。不启动进程。 */
  packageTargets(agentId: string): ReadonlyArray<PackageTarget>;
  /** ACP Registry 里某个条目的版本;会联网,拉不到时抛错。 */
  registryVersion(
    registryId: string,
    options?: { readonly fresh?: boolean },
  ): Promise<string | null>;
  /** 某个 agent 的模型状态,能力已合并(agent 上报 > 学到的 > 模型库)。 */
  modelState(agentId: string): AgentModelState;
  /** 某个 agent 的某个模型收不收图片(见 `imageInputOf`)。 */
  imageInput(agentId: string, modelId: string | null): "yes" | "no" | "unknown";
  /** 某个 agent 的某个模型的上下文窗口(见 `contextWindowOf`);不知道是 null。 */
  contextWindow(agentId: string, modelId: string | null): number | null;
  /** 这个账号下 agent 自己说免费的模型 id;这个 agent 问不了、没装或问不出来是 null(读取模型时用)。 */
  modelCosts(agentId: string): Promise<ModelCostInfo | null>;
  /** 订阅额度下各模型的消耗档位(清单 id → 档位);这个 agent 没有、`ZULV_MODELS_OFFLINE=1` 或问不出来是 null(读取模型时用)。 */
  modelAllowances(agentId: string): Promise<GoAllowances | null>;
  /** 还没装(找不到命令)的返回 null。demo 返回内置 fake agent 的命令。 */
  launchSpec(agentId: string): LaunchSpec | null;
  /** 添加实例:内置预设(`agentId` 等于预设 id 就是启用默认槽,否则是额外实例)或本地命令。 */
  add(input: AddAgentInput): AgentInfo;
  /** 在 ACP Registry 里搜索(只列能装的 npx 类、且不是内置预设自己的)。会联网。 */
  searchRegistry(query: string, limit?: number): Promise<AcpRegistrySearchResult>;
  /** 把 Registry 里的 agent 装到 zulv 自己的目录(装完才返回);之后用 `add({ source: "registry" })` 加成实例。 */
  prepareRegistryAgent(
    registryId: string,
    source?: AcpRegistrySource,
  ): Promise<AcpRegistryPrepareResult>;
  /** `prepareRegistryAgent` 进行中的进度;没在装是 null。 */
  registryInstallProgress(registryId: string): AgentInstallProgress | null;
  save(input: { agentId?: string; name: string; kind: AgentKind; command: string }): AgentInfo;
  getEnv(agentId: string): AgentEnv;
  setEnv(agentId: string, env: AgentEnv): AgentInfo;
  setProfile(agentId: string, profile: AgentProfile): AgentInfo;
  setColor(agentId: string, color: string | null): AgentInfo;
  setIcon(agentId: string, icon: string | null): AgentInfo;
  /** 删除额外实例;内置默认槽是重置(回到出厂的显示和开关、清掉环境变量)。 */
  remove(agentId: string): void;
  setEnabled(agentId: string, enabled: boolean): AgentInfo;
  /**
   * 手动排序(设置里拖拽):`agentIds` 排在最前,没提到的(没列出的默认槽、之后新加的)保持原顺序跟在后面。
   * 有不认识的 id 或重复时抛错。顺序同时决定选择器里的排列和默认 Provider(开着且好的第一个)。
   */
  reorder(agentIds: ReadonlyArray<string>): AgentList;
  /** 把 agent 装到 zulv 自己的目录里(只有带 `install` 的内置 agent);装完才返回,失败抛错。 */
  install(agentId: string): Promise<AgentInfo>;
  /** 取消正在进行的安装。 */
  cancelInstall(agentId: string): AgentInfo;
  /** 删掉 zulv 装的那份(不碰用户自己装的)。 */
  removeInstall(agentId: string): AgentInfo;
  /** zulv 装 agent 的目录,和其中各安装键现在用着什么(存储清理用)。 */
  toolInstalls(): ToolInstalls;
  /** 把 zulv 管理的 Provider 手动升级到最新版本(npm 的 latest 或 ACP Registry 最新版);已是最新时不重装。 */
  upgrade(agentId: string): Promise<{
    readonly info: AgentInfo;
    readonly upgraded: boolean;
    readonly version: string;
  }>;
  /**
   * 重新检查开着且装了的 agent 的状态(spawn 进程:握手、读版本和登录状态)并更新缓存。
   * `deep` 才会为 ACP agent 开一个临时会话确认登录状态,只在用户主动刷新时用;
   * `deferFailure` 用于后台定时检查:原本 ready 的这次检查失败时先不更新(`deferred`),由调用方稍后重查。
   */
  refresh(
    agentId: string,
    options?: { readonly deep?: boolean; readonly deferFailure?: boolean },
  ): Promise<{ readonly info: AgentInfo; readonly deferred: boolean }>;
}

type AgentPreset = Omit<
  AgentDef,
  "source" | "base" | "env" | "profile" | "color" | "icon" | "baseEnv" | "managedOnly"
> & {
  /** 这个预设对应的 ACP Registry agent id:Registry 搜索里不再列出它们。 */
  readonly registryIds?: ReadonlyArray<string>;
};

const majorOf = (version: string | null): number => {
  const major = /(\d+)\./.exec(version ?? "")?.[1];
  return major === undefined ? 0 : Number(major);
};
/** 内置预设。以后要加别的 agent,往这里写一行即可。demo 的命令在运行时换成内置 fake agent。 */
const PRESETS: ReadonlyArray<AgentPreset> = [
  {
    id: "pi",
    name: "pi",
    kind: "pi",
    command: ["pi"],
    registryIds: ["pi-acp"],
    builtin: true,
    enabledByDefault: true,
    hint: { command: "npm install -g --ignore-scripts @earendil-works/pi-coding-agent" },
    latest: { npm: "@earendil-works/pi-coding-agent" },
    packages: PI_PACKAGES,
  },
  {
    id: "claude",
    name: "Claude Code",
    kind: "acp",
    // Claude Code 本身不说 ACP,靠官方适配器;适配器 zulv 能替用户装(版本取发布满一周的稳定版)
    command: ["claude-agent-acp"],
    registryIds: ["claude-acp"],
    builtin: true,
    enabledByDefault: true,
    titleModels: [/^haiku$/, /haiku/i],
    catalogProviders: ["anthropic"],
    install: {
      package: "@agentclientprotocol/claude-agent-acp",
      version: "0.113.0",
      bin: "claude-agent-acp",
    },
    // 适配器自己带着 Claude Code(SDK 的 claudeCodeVersion);没设 CLAUDE_CODE_EXECUTABLE 时用的不是用户 PATH 里的 claude
    underlying: {
      dependency: "@anthropic-ai/claude-agent-sdk",
      versionField: "claudeCodeVersion",
      executableEnv: "CLAUDE_CODE_EXECUTABLE",
      latest: { npm: "@anthropic-ai/claude-code" },
    },
    hint: { url: "https://github.com/agentclientprotocol/claude-agent-acp" },
    packages: CLAUDE_PACKAGES,
  },
  {
    id: "codex",
    name: "Codex",
    kind: "acp",
    // Codex 本身不说 ACP,靠官方适配器(它再带 @openai/codex 的平台二进制);适配器 zulv 能替用户装
    command: ["codex-acp"],
    registryIds: ["codex-acp"],
    builtin: true,
    enabledByDefault: true,
    titleModels: [/^gpt-6-luna$/, /luna/i, /mini/i],
    catalogProviders: ["openai"],
    install: { package: "@agentclientprotocol/codex-acp", version: "2.16.1", bin: "codex-acp" },
    // 适配器依赖 @openai/codex;没设 CODEX_PATH 时用它自带的,不是用户 PATH 里的 codex
    underlying: {
      dependency: "@openai/codex",
      executableEnv: "CODEX_PATH",
      latest: { npm: "@openai/codex" },
    },
    hint: { url: "https://github.com/agentclientprotocol/codex-acp" },
    packages: CODEX_PACKAGES,
  },
  {
    id: "omp",
    name: "omp",
    kind: "acp",
    command: ["omp", "acp"],
    builtin: true,
    enabledByDefault: false,
    hint: { url: "https://omp.sh" },
    packages: OMP_PACKAGES,
  },
  {
    id: "opencode",
    name: "opencode",
    kind: "acp",
    command: ["opencode", "acp"],
    registryIds: ["opencode", "opencode-v2"],
    builtin: true,
    enabledByDefault: false,
    hint: { command: "npm install -g opencode-ai", url: "https://opencode.ai" },
    // opencode 2.x 发布在 @opencode/cli,1.x 在 opencode-ai(它的 latest 停在 1.x);只在已装的大版本里比
    latest: (current) => ({ npm: majorOf(current) >= 2 ? "@opencode/cli" : "opencode-ai" }),
    packages: OPENCODE_PACKAGES,
  },
  {
    id: "grok",
    name: "Grok Build",
    kind: "acp",
    command: ["grok", "agent", "stdio"],
    registryIds: ["grok-build"],
    builtin: true,
    enabledByDefault: false,
    catalogProviders: ["xai"],
    // 不跑安装脚本也能用:它的启动脚本会直接去找对应平台的二进制子包
    install: { package: "@xai-official/grok", version: "1.0.105", bin: "grok" },
    hint: { url: "https://x.ai/cli" },
    packages: GROK_PACKAGES,
  },
  {
    id: "antigravity",
    name: "Antigravity",
    kind: "acp",
    command: ["antigravity", "acp", "--process-per-session"],
    registryIds: ["antigravity-acp"],
    builtin: true,
    enabledByDefault: false,
    catalogProviders: ["google", "anthropic"],
    // Google 只发预编译包(没有 npm 包):固定版本和各平台的 sha256(来自 ACP Registry),下载后校验再解压
    install: {
      package: "antigravity-acp",
      version: "1.5.29",
      binary: {
        "darwin-aarch64": {
          archive:
            "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/darwin-arm/cli_mac_arm64.tar.gz",
          sha256: "66fd36a9d337ab7328d1c5fc617724c2bc1e4cd42918c4cb59dcaa8e4c26e664",
          cmd: "./antigravity",
        },
        "darwin-x86_64": {
          archive:
            "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/darwin-x64/cli_mac_x64.tar.gz",
          sha256: "3a7daf4897fca675e52cba96a81a94feb8f62d78812b22c27d80621f3acecf5d",
          cmd: "./antigravity",
        },
        "linux-x86_64": {
          archive:
            "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-x64/cli_linux_x64.tar.gz",
          sha256: "617ab53be8c77ad6c496ca9d3d108f569612b82785d639c69c45b0075b263555",
          cmd: "./antigravity",
        },
        "linux-aarch64": {
          archive:
            "https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.29-4984632496750592/linux-arm/cli_linux_arm64.tar.gz",
          sha256: "b9669b72775e0fe604ae71389b2b4fd34bf4a0dc8ed4edae7806349a677a6a20",
          cmd: "./antigravity",
        },
      },
    },
    hint: { url: "https://antigravity.google/docs/ide/extensions" },
    latest: { registry: "antigravity-acp" },
    packages: ANTIGRAVITY_PACKAGES,
  },
  {
    id: "kiro",
    name: "Kiro",
    kind: "acp",
    command: ["kiro-cli", "acp"],
    registryIds: ["kiro"],
    builtin: true,
    enabledByDefault: false,
    // Amazon 只发预编译包(没有 npm 包):版本和 sha256 取自 ACP Registry,下载后校验再解压;登录走 `kiro-cli login`(终端)
    install: {
      package: "kiro-cli",
      version: "3.8.2",
      binary: {
        "darwin-aarch64": {
          archive:
            "https://prod.download.cli.kiro.dev/stable/3.8.2/kirocli-universal-darwin.tar.gz",
          sha256: "b143e864ea265e7e163aa2954f229f76963a09d84bfd599025ecc61338e82778",
          cmd: "./kirocli/bin/kiro-cli",
        },
        "darwin-x86_64": {
          archive:
            "https://prod.download.cli.kiro.dev/stable/3.8.2/kirocli-universal-darwin.tar.gz",
          sha256: "b143e864ea265e7e163aa2954f229f76963a09d84bfd599025ecc61338e82778",
          cmd: "./kirocli/bin/kiro-cli",
        },
        "linux-x86_64": {
          archive: "https://prod.download.cli.kiro.dev/stable/3.8.2/kirocli-x86_64-linux.tar.gz",
          sha256: "70f35929ff171198e99e498ef405c50f3a589b393c832623a4fe7a90b9963aa1",
          cmd: "./kirocli/bin/kiro-cli",
        },
        "linux-aarch64": {
          archive: "https://prod.download.cli.kiro.dev/stable/3.8.2/kirocli-aarch64-linux.tar.gz",
          sha256: "9c7845697cb20c2024dcba38e73f330336a6d9aaad44b955da0495f7aff0c7b7",
          cmd: "./kirocli/bin/kiro-cli",
        },
      },
    },
    hint: { url: "https://kiro.dev/docs/cli/acp/" },
    latest: { registry: "kiro" },
    packages: KIRO_PACKAGES,
  },
  {
    id: "commandcode",
    name: "Command Code",
    kind: "acp",
    command: ["cmd", "acp"],
    registryIds: ["command-code"],
    builtin: true,
    enabledByDefault: false,
    // 官方 Registry 还没收录;zulv 能替用户装(版本取发布满一周的稳定版),命令是包里的 `cmd`
    install: { package: "command-code", version: "1.93.6", bin: "cmd" },
    hint: { url: "https://commandcode.ai" },
    packages: COMMANDCODE_PACKAGES,
  },
  {
    id: "fx",
    name: "fx",
    kind: "acp",
    command: ["fx", "acp"],
    builtin: true,
    enabledByDefault: false,
    // Vercel Labs 的原生二进制(Zig),没有 npm 包;只能用户自己装,登录也在终端里 `fx login`
    hint: { command: "curl -fsSL https://fx.sh/setup.sh | bash", url: "https://fx.sh" },
    packages: FX_PACKAGES,
  },
  {
    id: "hermes",
    name: "Hermes",
    kind: "acp",
    command: ["hermes", "acp"],
    builtin: true,
    enabledByDefault: false,
    // 官方 ACP Registry 还没收录它(分发渠道未达标),走不了 Registry 安装,只能用户自己装;
    // 配置和凭据在 $HERMES_HOME(默认 ~/.hermes),多账号隔离用 HERMES_HOME 环境变量;
    // 登录走应用内它声明的 authMethods,或终端里 `hermes setup`
    hint: {
      command: "curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash",
      url: "https://hermesagent.com",
    },
    packages: HERMES_PACKAGES,
  },
  {
    id: "devin",
    name: "Devin",
    kind: "acp",
    command: ["devin", "acp"],
    registryIds: ["devin"],
    builtin: true,
    enabledByDefault: false,
    // Cognition 的原生二进制(ACP Registry 里只有二进制分发,没有 npm 包),只能用户自己装;登录走 `devin auth login`(终端)
    hint: {
      command: "curl -fsSL https://cli.devin.ai/install.sh | bash",
      url: "https://docs.devin.ai/cli",
    },
    packages: DEVIN_PACKAGES,
    // 没登录也建得起会话,又没有 auth/status:问 `devin auth status`("Logged in (via Devin)." / "Not logged in.")
    authProbe: {
      args: ["auth", "status"],
      login: "devin auth login",
      parse: (output) => {
        if (/\bnot logged in\b/i.test(output)) return { auth: "unauthenticated" };
        const logged = /\blogged in(?:\s*\(via ([^)]+)\))?/i.exec(output);
        return logged === null
          ? null
          : { auth: "authenticated", account: { label: logged[1] ?? "Devin" } };
      },
    },
  },
  {
    id: "vibe",
    name: "Mistral Vibe",
    kind: "acp",
    command: ["vibe-acp"],
    registryIds: ["mistral-vibe"],
    builtin: true,
    enabledByDefault: false,
    catalogProviders: ["mistral"],
    // Mistral 官方预编译包(含 sha256,来自 ACP Registry):下载校验解压即用,登录走浏览器 OIDC 或 `vibe-acp --setup`
    install: {
      package: "mistral-vibe",
      version: "3.2.1",
      binary: {
        "darwin-aarch64": {
          archive:
            "https://github.com/mistralai/mistral-vibe/releases/download/v3.2.1/vibe-acp-darwin-aarch64-3.2.1.tar.gz",
          sha256: "7be49464557dd0390843b55b325a6825beba91e0f55d103b89512f8def58a9d9",
          cmd: "./vibe-acp",
        },
        "darwin-x86_64": {
          archive:
            "https://github.com/mistralai/mistral-vibe/releases/download/v3.2.1/vibe-acp-darwin-x86_64-3.2.1.tar.gz",
          sha256: "2fe832a77db44904eef8954d8b999078a751a3efd87a7056f68bdaecc1d76a54",
          cmd: "./vibe-acp",
        },
        "linux-x86_64": {
          archive:
            "https://github.com/mistralai/mistral-vibe/releases/download/v3.2.1/vibe-acp-linux-x86_64-3.2.1.tar.gz",
          sha256: "fceedafb68d3ada5825ff87641ec633237914c6374a2282a594d2b6af29823a1",
          cmd: "./vibe-acp",
        },
        "linux-aarch64": {
          archive:
            "https://github.com/mistralai/mistral-vibe/releases/download/v3.2.1/vibe-acp-linux-aarch64-3.2.1.tar.gz",
          sha256: "b5568283e688df7f08a29e40d467a0203e49d61217ea4b74a7941f745f1cca1c",
          cmd: "./vibe-acp",
        },
      },
    },
    hint: { url: "https://mistral.ai/products/vibe" },
    latest: { registry: "mistral-vibe" },
  },
  {
    id: "deepseek",
    name: "DeepSeek Harness",
    kind: "acp",
    // DeepSeek 的 Harness(dsh)自己不说 ACP,靠它的编辑器适配器 deepseek-acp;zulv 能替用户装(版本取发布满一周的稳定版)
    // 0.14.0 起才有回合用量(`_meta.quota`)、游标与 fork、`_session/steering`、下一步建议、会话标题,
    // zulv 的接线(用量 / 原生分支 / 终端卡片声明)都以它为最低版本
    command: ["deepseek-acp"],
    builtin: true,
    enabledByDefault: false,
    catalogProviders: ["deepseek"],
    install: { package: "deepseek-acp", version: "0.14.0", bin: "deepseek-acp" },
    // 登录走它声明的 authMethod(终端里跑 `deepseek-acp --setup` 把 API Key 存进 $DSH_HOME/.credentials.yaml),也能用 DEEPSEEK_API_KEY
    hint: { url: "https://github.com/xintaofei/deepseek-acp" },
    // 它没有 auth/status,而且没 key 也建得起会话(到第一个消息才报 MISSING_CREDENTIAL):看它自己存的凭据。
    // DSH 0.2 起凭据文件压过环境变量,所以两处都认、文件和它的顺序一致。
    credentials: {
      env: ["DEEPSEEK_API_KEY"],
      file: "${DSH_HOME:-~/.dsh}/.credentials.yaml",
      keys: ["DEEPSEEK_API_KEY"],
      login: "deepseek-acp --setup",
    },
    latest: { npm: "deepseek-acp" },
    packages: DEEPSEEK_PACKAGES,
  },
  {
    id: "droid",
    name: "Factory Droid",
    kind: "acp",
    // Factory 的官方 CLI 自己就说 ACP(exec 子命令);@factory/cli 带各平台的二进制子包,zulv 能替用户装,
    // 本机 PATH 上已有的 droid 优先。PATH 上的可能很老(0.233.0 没有 MCP、fork 和回合用量),升级走它自己的
    // `droid update` 或 npm
    command: ["droid", "exec", "--output-format", "acp-daemon"],
    registryIds: ["factory-droid"],
    builtin: true,
    enabledByDefault: false,
    // 用量(读它自己的会话设置文件)、原生 fork、并发 prompt 插话、--settings 的工具 hooks、终端 --resume
    // 都在 1.42.0 上核对,以它为最低版本
    install: { package: "@factory/cli", version: "1.42.0", bin: "droid" },
    hint: { url: "https://docs.factory.ai/cli/getting-started/overview" },
    latest: { npm: "@factory/cli" },
    packages: DROID_PACKAGES,
  },
  {
    id: DEMO_AGENT_ID,
    name: "Mu",
    kind: "acp",
    command: [],
    builtin: true,
    enabledByDefault: true,
  },
];

/** 实例 ID:字母开头,字母数字和 `-`、`_`,最长 64。 */
export const AGENT_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
/** 多实例自动分配的辨识色板(与前端 ACCENT_PRESETS 一致,按高对比度排序)。 */
export const INSTANCE_COLORS: ReadonlyArray<string> = [
  "#3d8bff",
  "#3fb36b",
  "#f0913a",
  "#8b6cf0",
  "#ec5f9a",
  "#2fc4a8",
  "#d9a516",
  "#ee5d5d",
];

function parseStoredColor(raw: string | null | undefined): string | undefined {
  return typeof raw === "string" && HEX_COLOR_PATTERN.test(raw) ? raw.toLowerCase() : undefined;
}

function normalizeColorInput(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!HEX_COLOR_PATTERN.test(trimmed)) throw new Error("Invalid color (expected #rrggbb).");
  return trimmed.toLowerCase();
}

const BRAND_ICON = /^brand:[a-z0-9-]{1,40}$/;
const PNG_ICON = /^data:image\/png;base64,([A-Za-z0-9+/]+={0,2})$/;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** 上传的图标(界面已压成小图):解码后最多这么大。 */
const MAX_ICON_BYTES = 64 * 1024;

/** 图标要么是内置品牌(`brand:<key>`),要么是 PNG 图片的 data URL;其余一律不收(SVG 等能带脚本的格式界面会先转成位图)。 */
function isValidIcon(value: string): boolean {
  if (BRAND_ICON.test(value)) return true;
  const png = PNG_ICON.exec(value)?.[1];
  if (png === undefined) return false;
  const body = Buffer.from(png, "base64");
  return (
    body.length > PNG_SIGNATURE.length &&
    body.length <= MAX_ICON_BYTES &&
    body.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  );
}

function parseStoredIcon(raw: string | null | undefined): string | undefined {
  return typeof raw === "string" && isValidIcon(raw) ? raw : undefined;
}

function normalizeIconInput(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null || raw.trim() === "") return null;
  const trimmed = raw.trim();
  if (!isValidIcon(trimmed))
    throw new Error(
      `Invalid icon (expected a built-in brand or a PNG image up to ${MAX_ICON_BYTES / 1024} KB).`,
    );
  return trimmed;
}

function pickUnusedColor(used: ReadonlySet<string>): string {
  return (
    INSTANCE_COLORS.find((color) => !used.has(color)) ??
    INSTANCE_COLORS[used.size % INSTANCE_COLORS.length]!
  );
}
const MAX_ENV_ENTRIES = 64;
const MAX_ENV_VALUE = 8192;

/** 环境变量:名字合法、值是不太长的字符串;空名字丢掉。 */
function cleanEnv(env: AgentEnv | undefined): AgentEnv {
  const entries = Object.entries(env ?? {}).filter(([name]) => name.trim() !== "");
  if (entries.length > MAX_ENV_ENTRIES) throw new Error("Too many environment variables.");
  const clean: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!ENV_NAME_PATTERN.test(name)) throw new Error(`Invalid environment variable name: ${name}`);
    if (value.length > MAX_ENV_VALUE) throw new Error(`The value of ${name} is too long.`);
    clean[name] = value;
  }
  return clean;
}

const parseEnv = (json: string | null | undefined): AgentEnv => {
  try {
    const value = JSON.parse(json ?? "{}") as unknown;
    return typeof value === "object" && value !== null ? (value as AgentEnv) : {};
  } catch {
    return {};
  }
};

const envKey = (env: AgentEnv): string =>
  JSON.stringify(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1)));

export const splitCommand = (command: string | undefined): string[] =>
  command?.trim().split(/\s+/).filter(Boolean) ?? [];

/** 被动查找:只看文件在不在、能不能执行,不启动任何进程。绝对路径直接检查,否则按 PATH 找。 */
export function resolveExecutable(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  return resolveOnPath(command, env, process.platform);
}
export const findExecutable = (command: string, env: NodeJS.ProcessEnv = process.env): boolean =>
  resolveExecutable(command, env) !== null;

/** 上次检查的结果(只缓存在内存里,重启后重新检查);命令或协议变了就作废。 */
interface Health {
  readonly status: "ready" | "warning" | "error";
  readonly auth: AgentAuthStatus;
  readonly account: AgentAccount | undefined;
  readonly version: string | null;
  readonly message: string | undefined;
  readonly checkedAt: string;
}

/** 对外的状态部分(AgentInfo 里和检查有关的字段)。 */
type HealthView = Pick<AgentInfo, "status" | "auth" | "version" | "checkedAt"> & {
  readonly message?: string;
  readonly account?: AgentAccount;
};

const MAX_MESSAGE_CHARS = 300;
const VERSION_TIMEOUT_MS = 5000;

/** 错误信息给人看:只留第一行,截短。 */
const brief = (error: unknown): string => {
  const text = (error instanceof Error ? error.message : String(error)).trim().split("\n")[0] ?? "";
  return text.length > MAX_MESSAGE_CHARS ? `${text.slice(0, MAX_MESSAGE_CHARS)}…` : text;
};

/** `<command> --version`,读不出来(没这个选项、超时、非零退出)就是 null。pi 的 RPC 不报版本,只能这样问。 */
function readVersion(
  file: string,
  args: ReadonlyArray<string>,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  return new Promise((resolve) => {
    execCommand(
      file,
      [...args, "--version"],
      { cwd, env, timeout: VERSION_TIMEOUT_MS },
      (error, stdout, stderr) =>
        resolve(
          error === null
            ? (`${stdout}\n${stderr}`.match(/\bv?(\d+\.\d+\.\d+\S*)/)?.[1] ?? null)
            : null,
        ),
    );
  });
}

/** 跑 agent 自己的 CLI 问登录状态:非零退出也要输出(没登录常常就是非零);起不来、超时是 null。 */
function readOutput(
  file: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  return new Promise((resolve) => {
    execCommand(
      file,
      args,
      { cwd: tmpdir(), env, timeout: VERSION_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) =>
        resolve(
          error !== null && (error as NodeJS.ErrnoException).code === "ENOENT"
            ? null
            : error !== null && error.killed === true
              ? null
              : `${stdout}\n${stderr}`,
        ),
    );
  });
}

interface AgentRow {
  agent_id: string;
  name: string;
  kind: string;
  command_json: string;
  source: string;
  base: string | null;
  env_json: string;
  profile_json: string | null;
  color: string | null;
  icon: string | null;
  install_json: string | null;
}

function parseSnapshot(json: string | null): RegistrySnapshot | null {
  try {
    const value = JSON.parse(json ?? "null") as RegistrySnapshot | null;
    if (value === null || typeof value.package !== "string" || typeof value.version !== "string")
      return null;
    if (value.binary === undefined) return value;
    // 预编译分发:下载地址和校验和是以后要拿去下载、执行的,读出来时再校验一遍
    const binary = parseBinaryTargets(value.binary);
    if (Object.keys(binary).length === 0) return null;
    const { localCommand, ...rest } = value;
    return {
      ...rest,
      binary,
      ...(typeof localCommand === "string" && LOCAL_COMMAND.test(localCommand)
        ? { localCommand }
        : {}),
    };
  } catch {
    return null;
  }
}

function parseInstallOverride(
  json: string | null | undefined,
  base: InstallSpec,
): InstallSpec | null {
  try {
    const value = JSON.parse(json ?? "null") as Partial<InstallSpec> | null;
    if (value === null || typeof value !== "object") return null;
    if (
      value.package !== base.package ||
      typeof value.version !== "string" ||
      value.version.trim() === ""
    )
      return null;
    if (base.binary !== undefined) {
      if (value.binary === undefined || typeof value.binary !== "object" || value.binary === null)
        return null;
      return { ...base, version: value.version, binary: value.binary };
    }
    if (value.binary !== undefined) return null;
    return { ...base, version: value.version };
  } catch {
    return null;
  }
}

export interface AgentRegistryOptions {
  readonly db: Db;
  /** demo agent 的启动命令(内置 fake agent,测试夹具);不传就没有 demo(生产环境不带它)。 */
  readonly fakeAgentCommand?: ReadonlyArray<string>;
  /** pi 的会话文件放在这个目录下,不污染用户自己的 ~/.pi。 */
  readonly piSessionDir?: string;
  /** zulv 给 pi 带的扩展(接 MCP 用)写在这个目录下。 */
  readonly piExtensionDir?: string;
  /** zulv 替用户装的 agent 放在这里(`<toolsDir>/<agentId>/<version>/`)。 */
  readonly toolsDir?: string;
  /** zulv 托管的账号隔离目录根路径(`<profilesDir>/<agentId>`)。 */
  readonly profilesDir?: string;
  readonly env?: NodeJS.ProcessEnv;
  /** ACP Registry 客户端;测试注入固定索引,默认读官方的。 */
  readonly acpRegistry?: AcpRegistry;
  /** 模型库的能力补全;不传就只用 agent 自己上报的和用过之后学到的。 */
  readonly modelCatalog?: ModelCatalog;
  /** 查 npm 包最新版本的函数(测试注入用;默认走 `resolveNpmLatest`)。 */
  readonly resolveNpmLatest?: (pkg: string) => Promise<string>;
}

/** 添加 Registry agent 时记下的快照:之后启动不依赖网络。 */
interface RegistrySnapshot {
  readonly name: string;
  readonly package: string;
  readonly version: string;
  readonly args: ReadonlyArray<string>;
  readonly env: AgentEnv;
  readonly website: string | null;
  readonly candidates: ReadonlyArray<string>;
  /** 预编译分发:各平台的下载包(启动参数在各目标里);没有就是 npx 分发。 */
  readonly binary?: Readonly<Record<string, BinaryTarget>>;
  /** 用户选了用服务端 PATH 里已有的程序(命令名);没有就是用 zulv 下载的那份。 */
  readonly localCommand?: string;
}

const LOCAL_COMMAND = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const registryInstallKey = (registryId: string): string => `registry-${registryId}`;

// 官方索引里很多包实际装不起来:亲自验证过能加进来的排在前面并标记 verified,其余照样列出,
// 界面默认折叠。验证通过一个再往里加。
const VERIFIED_REGISTRY_IDS: ReadonlySet<string> = new Set([
  "factory-droid",
  "github-copilot-cli",
  "codebuddy-code",
  "junie",
  "gemini",
  "cline",
  "kimi-code",
  "minimax-code",
  "glm-acp-agent",
  "qoder",
  "kilo",
]);

/** 官方 Registry 里 zulv 明确不支持的条目(如已被官方归档的旧版 CLI):搜索照常列出但标 `supported: false` 并带原因,`prepare`/`add` 拒绝。值为英文原因(界面原样展示在 `unavailable` 里)。 */
const UNSUPPORTED_REGISTRY_IDS: ReadonlyMap<string, string> = new Map([
  ["kimi", "Archived by Moonshot AI; use Kimi Code (kimi-code) instead"],
]);

const unsupportedReasonOf = (registryId: string): string | undefined =>
  UNSUPPORTED_REGISTRY_IDS.get(registryId);

/** 这台服务端要用的预编译包没有 sha256:装的时候只能信 https 下载。 */
const lacksChecksum = (agent: RegistryAgent): boolean => {
  const key = platformTarget();
  const target = key === null ? undefined : agent.binary?.[key];
  return target !== undefined && target.sha256 === undefined;
};

/** 预编译包解压后的可执行文件名(去掉 .exe),也就是用户自己装的话 PATH 里的命令名;npx 分发没有。 */
const localCommandOf = (agent: RegistryAgent): string | null => {
  const key = platformTarget();
  const cmd = key === null ? undefined : agent.binary?.[key]?.cmd;
  const name = cmd
    ?.split("/")
    .pop()
    ?.replace(/\.exe$/i, "");
  return name !== undefined && LOCAL_COMMAND.test(name) ? name : null;
};

/** 预编译包从哪个域名下载(界面显示给用户判断来源);取当前平台的。 */
const downloadHostOf = (agent: RegistryAgent): string => {
  const key = platformTarget();
  const target = key === null ? undefined : agent.binary?.[key];
  try {
    return target === undefined ? "" : new URL(target.archive).hostname;
  } catch {
    return "";
  }
};

const snapshotOf = (agent: RegistryAgent): RegistrySnapshot => {
  const unscoped = agent.package.split("/").pop() ?? agent.package;
  return {
    name: agent.name,
    package: agent.package,
    version: agent.packageVersion,
    args: agent.args,
    env: agent.env,
    website: agent.website,
    candidates: [...new Set([agent.id, unscoped, unscoped.replace(/-acp$/, "")])],
    ...(agent.binary === undefined ? {} : { binary: agent.binary }),
  };
};

const specOf = (snapshot: RegistrySnapshot): InstallSpec =>
  snapshot.binary === undefined
    ? {
        package: snapshot.package,
        version: snapshot.version,
        binCandidates: snapshot.candidates,
        scripts: true,
      }
    : { package: snapshot.package, version: snapshot.version, binary: snapshot.binary };

/** 启动参数:npx 分发是快照里的;预编译分发跟着平台走(这台机器没有对应的包就是空)。 */
const launchArgsOf = (snapshot: RegistrySnapshot): ReadonlyArray<string> => {
  if (snapshot.binary === undefined) return snapshot.args;
  const key = platformTarget();
  return (key === null ? undefined : snapshot.binary[key]?.args) ?? [];
};

/** 这台机器能不能用这个条目(预编译分发要有当前平台的包)。 */
const runsHere = (agent: RegistryAgent): boolean => {
  if (agent.binary === undefined) return true;
  const key = platformTarget();
  return key !== null && agent.binary[key] !== undefined;
};

export function createAgentRegistry({
  db,
  fakeAgentCommand,
  piSessionDir = join(tmpdir(), "zulv-pi-sessions"),
  piExtensionDir = join(tmpdir(), "zulv-pi-extensions"),
  toolsDir = join(tmpdir(), "zulv-tools"),
  profilesDir = join(toolsDir, "..", "profiles"),
  env = process.env,
  acpRegistry = createAcpRegistry({ cachePath: join(toolsDir, "..", "acp-registry.json") }),
  modelCatalog,
  resolveNpmLatest: lookupNpmLatest = (pkg) => resolveNpmLatest(pkg, { env }),
}: AgentRegistryOptions): AgentRegistry {
  const presets =
    fakeAgentCommand === undefined
      ? PRESETS.filter((preset) => preset.id !== DEMO_AGENT_ID)
      : PRESETS;
  const presetOf = (id: string | null | undefined): AgentPreset | undefined =>
    presets.find((preset) => preset.id === id);
  const prepared = new Map<string, RegistrySnapshot>();
  /** `add` 里的 `env` 是实例的环境变量,会盖住服务端环境,找 PATH 要用这个。 */
  const hostEnv = env;
  /** 正在做"装完后起一次确认能用"的安装键(给进度显示)。 */
  const verifying = new Set<string>();
  const adapters = new Map<string, { key: string; adapter: ProviderAdapter }>();
  const healths = new Map<string, { key: string; health: Health }>();
  const checks = new Map<string, Promise<{ info: AgentInfo; deferred: boolean }>>();
  const upgrades = new Map<
    string,
    {
      readonly promise: Promise<{
        readonly info: AgentInfo;
        readonly upgraded: boolean;
        readonly version: string;
      }>;
      cancelled: boolean;
    }
  >();
  const installer = createAgentInstaller({
    toolsDir,
    env,
    hasCommand: (command) => findExecutable(command, env),
  });

  const effectiveInstall = (preset: AgentPreset): InstallSpec | undefined => {
    const base = preset.install;
    if (base === undefined) return undefined;
    const saved = db
      .prepare("SELECT spec_json FROM agent_installs WHERE install_key = ?")
      .get(preset.id) as { spec_json: string } | undefined;
    const override = parseInstallOverride(saved?.spec_json, base);
    if (override === null) return base;
    const order = compareVersions(override.version, base.version);
    if (order === null || order <= 0) return base;
    return installer.managedCommand(preset.id, override) !== null ? override : base;
  };

  const settingsRow = (agentId: string) =>
    db
      .prepare(
        "SELECT enabled, env_json, profile_json, color, icon FROM agent_settings WHERE agent_id = ?",
      )
      .get(agentId) as
      | {
          enabled: number;
          env_json: string;
          profile_json: string | null;
          color: string | null;
          icon: string | null;
        }
      | undefined;

  const custom = (): AgentDef[] =>
    (
      db
        .prepare("SELECT * FROM agents ORDER BY created_at, agent_id")
        .all() as unknown as AgentRow[]
    ).flatMap((row): AgentDef[] => {
      const env = parseEnv(row.env_json);
      const profile = parseProfile(row.profile_json);
      const color = parseStoredColor(row.color);
      const icon = parseStoredIcon(row.icon);
      if (row.source === "builtin") {
        const preset = presetOf(row.base);
        if (preset === undefined) return [];
        const install = effectiveInstall(preset);
        return [
          {
            ...preset,
            ...(install === undefined ? {} : { install }),
            id: row.agent_id,
            name: row.name,
            builtin: false,
            enabledByDefault: true,
            source: "builtin",
            base: preset.id,
            env,
            profile,
            ...(color === undefined ? {} : { color }),
            ...(icon === undefined ? {} : { icon }),
          },
        ];
      }
      if (row.source === "registry") {
        const snapshot = parseSnapshot(row.install_json);
        if (snapshot === null || row.base === null) return [];
        const spec = specOf(snapshot);
        const managed = installer.managedCommand(registryInstallKey(row.base), spec);
        // 用户选了本机的程序:和内置预设一样 PATH 里的优先,没有了才退回 zulv 装的那份(没装就是不可用)
        const local = snapshot.localCommand;
        return [
          {
            id: row.agent_id,
            name: row.name,
            kind: "acp",
            command: [
              local ?? managed ?? snapshot.candidates[0] ?? row.agent_id,
              ...launchArgsOf(snapshot),
            ],
            builtin: false,
            source: "registry",
            base: row.base,
            env,
            profile,
            ...(color === undefined ? {} : { color }),
            ...(icon === undefined ? {} : { icon }),
            baseEnv: snapshot.env,
            ...(local === undefined ? { managedOnly: true } : {}),
            enabledByDefault: true,
            install: spec,
            ...(snapshot.website === null ? {} : { hint: { url: snapshot.website } }),
          },
        ];
      }
      return [
        {
          id: row.agent_id,
          name: row.name,
          kind: row.kind === "pi" ? "pi" : "acp",
          command: JSON.parse(row.command_json) as string[],
          builtin: false,
          source: "command",
          env,
          profile: DEFAULT_PROFILE,
          ...(color === undefined ? {} : { color }),
          ...(icon === undefined ? {} : { icon }),
          enabledByDefault: true,
        },
      ];
    });

  const defaults = (): AgentDef[] =>
    presets.map((preset) => {
      const install = effectiveInstall(preset);
      const row = settingsRow(preset.id);
      const color = parseStoredColor(row?.color);
      const icon = parseStoredIcon(row?.icon);
      return {
        ...preset,
        ...(install === undefined ? {} : { install }),
        source: "builtin",
        env: parseEnv(row?.env_json),
        profile: parseProfile(row?.profile_json),
        ...(color === undefined ? {} : { color }),
        ...(icon === undefined ? {} : { icon }),
      };
    });

  const ORDER_KEY = "agent_order";
  const savedOrder = (): string[] => {
    const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(ORDER_KEY) as
      | { value: string }
      | undefined;
    if (row === undefined) return [];
    try {
      const parsed: unknown = JSON.parse(row.value);
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === "string")
        : [];
    } catch {
      return [];
    }
  };
  /** 用户排过的在前(按排的顺序),其余保持出厂顺序跟在后面。 */
  const all = (): AgentDef[] => {
    const natural = [...defaults(), ...custom()];
    const order = savedOrder();
    if (order.length === 0) return natural;
    const rank = new Map(order.map((id, index) => [id, index]));
    const known = (agent: AgentDef) => rank.get(agent.id);
    return [
      ...natural
        .filter((agent) => known(agent) !== undefined)
        .sort((a, b) => known(a)! - known(b)!),
      ...natural.filter((agent) => known(agent) === undefined),
    ];
  };

  /** 装到 tools 目录里的键:基于预设的额外实例和默认槽共用同一份。 */
  const installKeyOf = (agent: AgentDef): string =>
    agent.source === "registry"
      ? registryInstallKey(agent.base ?? agent.id)
      : (agent.base ?? agent.id);

  const providerKeyOf = (agent: Pick<AgentDef, "source" | "base" | "id">): string | null =>
    agent.source === "command" ? null : (agent.base ?? agent.id);

  const profileCtx = (agentId: string) => ({ agentId, profilesDir });

  /** 启动用的环境变量:Registry 固定值 < 账号隔离目录变量 < 用户手填环境变量(纯计算,不碰磁盘)。 */
  const launchEnv = (agent: AgentDef): AgentEnv => ({
    ...agent.baseEnv,
    ...profileEnvOf(providerKeyOf(agent), agent.profile ?? DEFAULT_PROFILE, profileCtx(agent.id)),
    ...agent.env,
  });

  /** 真正启动进程前确保托管/共享配置目录已物化就绪。 */
  const ensureProfile = (agent: AgentDef): void => {
    materializeProfile(
      providerKeyOf(agent),
      agent.profile ?? DEFAULT_PROFILE,
      profileCtx(agent.id),
    );
  };

  /** 用户自己装在 PATH 里的优先;没有才用 zulv 装的那份(换成绝对路径,不依赖 PATH)。 */
  const launchCommand = (agent: AgentDef): ReadonlyArray<string> => {
    if (agent.id === DEMO_AGENT_ID && agent.builtin) return fakeAgentCommand ?? agent.command;
    if (agent.managedOnly === true) return agent.command;
    const [command, ...rest] = agent.command;
    if (agent.install === undefined || command === undefined || findExecutable(command, env))
      return agent.command;
    const managed = installer.managedCommand(installKeyOf(agent), agent.install);
    if (managed === null) return agent.command;
    const targetKey = platformTarget();
    const binaryArgs = targetKey === null ? undefined : agent.install.binary?.[targetKey]?.args;
    return [managed, ...(binaryArgs ?? rest)];
  };

  const registryIdOf = (agent: AgentDef): string | null =>
    agent.latest !== undefined && typeof agent.latest === "object" && "registry" in agent.latest
      ? agent.latest.registry
      : null;

  const canUpgradeSource = (agent: AgentDef): boolean => {
    if (agent.source === "registry") return agent.base !== undefined;
    if (agent.install === undefined) return false;
    if (agent.install.binary === undefined) return true;
    return registryIdOf(agent) !== null;
  };

  const usingManaged = (agent: AgentDef): boolean => {
    if (agent.install === undefined) return false;
    if (installer.managedCommand(installKeyOf(agent), agent.install) === null) return false;
    if (agent.managedOnly === true) return true;
    const [command] = agent.command;
    return command !== undefined && !findExecutable(command, env);
  };

  /** 显式写了来源的用它;否则有 npm 安装包的(不是预编译包)查那个包。 */
  /** 基于预设的额外实例没有自己的 `underlying`,用预设的。 */
  const underlyingOf = (agent: AgentDef): UnderlyingSpec | undefined =>
    agent.underlying ?? presetOf(agent.base)?.underlying;
  const adapterPackageOf = (agent: AgentDef): string | undefined => {
    if (underlyingOf(agent) === undefined) return undefined;
    const install = agent.install ?? presetOf(agent.base)?.install;
    return install !== undefined && install.binary === undefined ? install.package : undefined;
  };
  const adapterPackageField = (agent: AgentDef): { adapterPackage?: string } => {
    const adapterPackage = adapterPackageOf(agent);
    return adapterPackage === undefined ? {} : { adapterPackage };
  };
  const latestSourceOf = (agent: AgentDef): LatestSource | LatestResolver | null => {
    const underlying = underlyingOf(agent);
    if (underlying !== undefined) return underlying.latest;
    if (agent.latest !== undefined) return agent.latest;
    if (
      agent.source === "registry" &&
      agent.base !== undefined &&
      agent.install?.binary !== undefined
    )
      return { registry: agent.base };
    const { install } = agent;
    return install !== undefined && install.binary === undefined ? { npm: install.package } : null;
  };
  const isEnabled = (agentId: string): boolean => {
    const row = settingsRow(agentId);
    if (row !== undefined) return row.enabled === 1;
    return presetOf(agentId)?.enabledByDefault ?? true;
  };

  /** demo 不依赖外部命令,总是好的,不用检查。 */
  const isDemo = (agent: AgentDef): boolean => agent.id === DEMO_AGENT_ID && agent.builtin;

  const availableOf = (agent: AgentDef): boolean => {
    if (agent.id === DEMO_AGENT_ID && agent.builtin) return true;
    const [command] = agent.command;
    if (command === undefined) return false;
    if (agent.managedOnly === true)
      return (
        agent.install !== undefined &&
        installer.managedCommand(installKeyOf(agent), agent.install) !== null
      );
    return (
      findExecutable(command, env) ||
      (agent.install !== undefined &&
        installer.managedCommand(installKeyOf(agent), agent.install) !== null)
    );
  };

  const setupOf = (agent: AgentDef): AgentSetup | undefined => {
    const { install, hint } = agent;
    if (install === undefined && hint === undefined) return undefined;
    const key = installKeyOf(agent);
    const installing = installer.installing(key) || upgrades.has(key);
    const installProgress = installer.progress(key);
    const blocked = install === undefined ? undefined : installer.blocked(install);
    const error = installer.lastError(key);
    const managed = install !== undefined && installer.managedCommand(key, install) !== null;
    const canUpgrade =
      managed &&
      usingManaged(agent) &&
      blocked === undefined &&
      !installing &&
      canUpgradeSource(agent);
    return {
      installable: install !== undefined,
      canInstall: install !== undefined && blocked === undefined && !installing,
      managed,
      canUpgrade,
      installing,
      ...(installProgress === undefined ? {} : { installProgress }),
      ...(blocked === undefined ? {} : { installBlocked: blocked }),
      ...(error === undefined ? {} : { installError: error }),
      ...(install === undefined ? {} : { package: install.package, version: install.version }),
      ...(hint?.command === undefined ? {} : { installCommand: hint.command }),
      ...(hint?.url === undefined ? {} : { documentationUrl: hint.url }),
    };
  };

  /**
   * 回合末用量(`turn.usage`)口径核对过的 agent(内置预设、它的额外实例、Registry 里的同名条目):
   * Codex、omp 只用回合合计;Claude 的 `_meta.quota.model_usage` 按模型拆分(含子 agent),优先用它;
   * opencode 的思考在输出之外;grok 的输入含缓存,完整用量在 `_meta.usage`。
   * Antigravity(1.6.1 实测)的 `usage` 是回合内各次请求的累计,`inputTokens` 不含缓存,思考是输出的子集,同 `total`。
   * vibe-acp 3.2.3(源码核对 + 实测)的 `usage` 是回合增量(快照做差),但 `inputTokens` 含缓存读、
   * 没有模型名和思考字段、子 agent 用量不计入,走 `cached-input`。实测一回合响应:
   * {inputTokens: 13141、outputTokens: 20、cachedReadTokens: 2048、totalTokens: 13161}。
   * deepseek-acp 0.14.0(源码核对)`session/prompt` 响应带合计 `usage` 和 `_meta.quota`(codex-acp 形状:
   * `token_count` + 按模型拆分的 `model_usage`,缓存写字段叫 `cacheWriteInputTokens`),输入不含缓存、
   * 思考是输出子集,走 `by-model`(0.13.0 及更早不报 token,开着也收不到,无害)。
   * fx 0.0.21(实测 probe,和它本地会话记录里的 `model_call` 逐条对得上)的 `usage` 是整回合合计
   * (一回合两次模型请求:输入 7905+8005、输出 99+75 → {inputTokens: 15910、outputTokens: 174、
   * cachedReadTokens: 15759、thoughtTokens: 99、totalTokens: 16084}),`inputTokens` 含缓存读、
   * `cachedReadTokens` 为 0 时也显式给、`thoughtTokens` 是输出子集,走 `cached-input`;取消的回合是空对象 `{}`。
   * Qoder CLI(1.1.86 实测;1.2.4 源码同样的响应形状)的 `session/prompt` 响应带 `usage` 和
   * `_meta.quota.model_usage`(token_count 是 snake_case,输入不含缓存),走 `by-model`;实测后端目前把
   * 所有 token 都报成 0,全 0 的回合不记,等它开始报数就自动算上。
   * devin 的 `usage` 只是最后一次请求(回合里有工具调用时少算),kiro 不报 token,别的没法登录核对,都不开。
   */
  const turnUsageMode = (
    agent: AgentDef,
  ): "total" | "by-model" | "separate-reasoning" | "grok" | "cached-input" | undefined => {
    const id = agent.base ?? agent.id;
    if (id === "codex" || id === "codex-acp" || id === "omp") return "total";
    if (id === "antigravity" || id === "antigravity-acp") return "total";
    if (id === "claude" || id === "claude-acp") return "by-model";
    if (deepseekBased(agent) || qoderBased(agent)) return "by-model";
    if (id === "opencode" || id === "opencode-v2") return "separate-reasoning";
    if (id === "grok" || id === "grok-build") return "grok";
    if (id === "vibe" || id === "mistral-vibe") return "cached-input";
    if (fxBased(agent)) return "cached-input";
    return undefined;
  };

  /** zulv 能采到回合用量:ACP 里核对过 token 口径的、pi,以及只给点数(Kiro)或读会话文件(Droid)的。 */
  const reportsUsage = (agent: AgentDef): boolean =>
    agent.kind === "pi" ||
    turnUsageMode(agent) !== undefined ||
    kiroBased(agent) ||
    droidBased(agent);

  /** 能报上下文构成的 agent:本地命令 `/context`,Claude 回 Markdown、omp 回纯文字(格式都核对过 2026-12)。 */
  const contextInspectOf = (agent: AgentDef): "claude-markdown" | "omp-text" | undefined => {
    const id = agent.base ?? agent.id;
    if (id === "claude" || id === "claude-acp") return "claude-markdown";
    if (id === "omp") return "omp-text";
    return undefined;
  };

  /**
   * 能在自己的会话上回退 / 分支的 ACP agent(Session Cursors 草案,核对过 claude-agent-acp 0.113、0.118 和
   * codex-acp 2.16.1 的游标、rewind 和 fork)。`fork`:只能整个会话复制(opencode 2.5.1 实测 `session/fork`
   * 复制出的会话带着历史、之后互不影响;没有游标和 rewind,1.x 不声明 fork 时退回文字交接;Antigravity 1.6.1 同样
   * 只有整段的 `session/fork`,实测复制出的会话记得之前的对话)。vibe-acp 3.2.3(源码核对 + 实测)声明了 `fork`,
   * 不带 `_meta.messageId` 的 `session/fork` 复制到源会话最后一个已结束回合,之后独立(实测 fork + load
   * 往返成功、历史完整);它的 rewind 是 `_rewind/to` 扩展方法、锚点是用户消息的 messageId,但 messageId 由
   * vibe-acp 自己生成且只对 Mistral VS Code 客户端回显(实测普通客户端收不到 user_message_chunk),回放里的
   * messageId 是合成的 imported-N,_rewind/preview 实测认不得,所以 zulv 拿不到锚点,回退照旧文字交接,
   * 只有"从最新一轮分支到新对话"走原生复制。deepseek-acp 0.14.0(源码核对)是游标这一套:`cursor_update`
   * 的游标(`before:<用户消息 id>`)只有 fork 能力——原地 rewind 是 AIR 扩展 `_session/rewind`,要求客户端
   * 声明 jetbrains.air,zulv 不声明(声明了会连 sessionFailure 结构化记录等一整套 AIR 行为一起打开),
   * 所以原地截断走 `openBranch` 的 fork 兜底(会话 id 换新);`session/fork` 带 cursorId 可用,
   * 游标只在客户端手上有实体时宣告,接回走 preferLoad 回放历史才有锚点。
   */
  const branchingOf = (agent: AgentDef): true | "fork" | undefined => {
    const id = agent.base ?? agent.id;
    if (id === "claude" || id === "claude-acp" || codexBased(agent)) return true;
    if (deepseekBased(agent)) return true;
    if (id === "antigravity" || id === "antigravity-acp") return "fork";
    if (vibeBased(agent)) return "fork";
    if (kiroBased(agent)) return "fork";
    if (qoderBased(agent)) return "fork";
    // 老版本(0.233.0)不声明 `sessionCapabilities.fork`,适配器退回文字交接
    if (droidBased(agent)) return "fork";
    return opencodeBased(agent) ? "fork" : undefined;
  };

  /**
   * opencode(内置的和 Registry 里的 opencode-v2):后台子 agent 跑完后它自己续的一轮没有忙 / 闲信号,
   * 靠 `quietTurns` 接住(2.5.1 实测)。
   */
  const opencodeBased = (agent: AgentDef): boolean => {
    const id = agent.base ?? agent.id;
    return id === "opencode" || id === "opencode-v2";
  };

  /** codex-acp(内置的 Codex 和 Registry 里的 codex-acp):只对它打开、核对过的 ACP 声明。 */
  const codexBased = (agent: AgentDef): boolean => {
    const id = agent.base ?? agent.id;
    return id === "codex" || id === "codex-acp";
  };

  /**
   * 停止回合时要顺带停掉目标的 agent(claude-agent-acp 0.120.1、codex-acp 2.18.0 实测,见 `acpGoal.ts`)。
   */
  const goalStopOf = (agent: AgentDef): "claude" | "codex" | undefined => {
    const id = agent.base ?? agent.id;
    if (id === "claude" || id === "claude-acp") return "claude";
    return codexBased(agent) ? "codex" : undefined;
  };

  /**
   * fx(Vercel Labs):原生权限模式切换会写穿它自己的全局配置(0.0.20 实测 probe:改 mode 配置项会改写
   * ~/.fx/settings.json 的 permission_mode,终端里直接用 fx 也跟着变)。打开后切成功记下待提示,
   * 回合开始时写成时间线提示(见 executors 的 consumeGlobalModeSwitch)。
   */
  const fxBased = (agent: AgentDef): boolean => {
    const id = agent.base ?? agent.id;
    return id === "fx";
  };

  /**
   * vibe-acp(内置的 Mistral Vibe 和 Registry 里的 mistral-vibe,3.2.3 源码核对 + 实测):
   * loop / goal 自己续的回合没有忙 / 闲信号,输出直接以 session/update 推送(agent.py 的注释承认
   * ACP 客户端看不见这些回合),靠 `quietTurns` 接住;声明了 `sessionCapabilities.fork`,走整段复制。
   * 实测 resume 只推 usage_update 和命令列表、不回放历史(quietTurns 不会误触);中途断线重连再
   * attach 的 snapshot reconcile 行为没实测,仍是已知边缘风险。
   */
  const vibeBased = (agent: AgentDef): boolean => {
    const id = agent.base ?? agent.id;
    return id === "vibe" || id === "mistral-vibe";
  };

  /**
   * deepseek-acp(内置的 DeepSeek Harness 和 Registry 里的同名条目):0.14.0 起才有回合用量、游标与
   * `_session/steering`,zulv 对它的接线(用量 `by-model`、原生分支游标、终端卡片声明)都以 0.14.0 为最低版本。
   */
  const deepseekBased = (agent: AgentDef): boolean => {
    const id = agent.base ?? agent.id;
    return id === "deepseek" || id === "deepseek-acp";
  };

  /**
   * grok(内置的和 Registry 里的 grok-build):2.0.25 录制的线格式显示生图工具 GenerateImage 的结果只回
   * 落盘路径(`rawOutput` 里 `{"type":"ImageGen","path":…}` 的对象),不回传图片数据,它自己的 TUI 读文件
   * 展示、ACP 客户端什么都看不到。打开 `imageFileResults` 让适配器自己把落盘的图片读出来发成 `item.image`。
   */
  const grokBased = (agent: AgentDef): boolean => {
    const id = agent.base ?? agent.id;
    return id === "grok" || id === "grok-build";
  };

  /** kiro-cli(内置的和 Registry 里的 kiro):实测 3.13.0 声明 `sessionCapabilities.fork`,走整段复制。 */
  const kiroBased = (agent: AgentDef): boolean => {
    const id = agent.base ?? agent.id;
    return id === "kiro";
  };

  /**
   * Qoder CLI(Registry 里的 qoder 和命令行实例):1.1.86 实测声明 `sessionCapabilities.fork`,
   * 发过消息后 `session/fork` 复制出的会话带历史、之后互不影响;没有 rewind 方法(`session/rewind` 返回
   * Method not found)也没有计划模式或自主续轮的 ACP 信号,所以只开原生整段分支。
   */
  const qoderBased = (agent: AgentDef): boolean =>
    isQoderTarget({
      agentId: agent.id,
      provider: agent.base ?? agent.id,
      command: agent.command,
    });

  /** Factory Droid(内置预设、Registry 里的 factory-droid、用户自己填的 droid 命令行实例)。 */
  const droidBased = (agent: AgentDef): boolean =>
    isFactoryTarget({
      agentId: agent.id,
      provider: agent.base ?? agent.id,
      command: agent.command,
    });

  function adapterFor(agent: AgentDef): ProviderAdapter {
    const command = launchCommand(agent);
    const key = `${agent.kind}\0${command.join("\0")}\0${envKey(launchEnv(agent))}`;
    const cached = adapters.get(agent.id);
    if (cached?.key === key) return cached.adapter;
    const [file = process.execPath, ...args] = command;
    const spawnEnv = launchEnv(agent);
    // 和查找可执行文件、账号探测用同一份环境:只给实例变量的话,子进程按 process.env 的 PATH 找命令
    const extraEnv = { env: { ...env, ...spawnEnv } };
    const adapter =
      agent.kind === "pi"
        ? createPiAdapter({
            readVersion: (cwd) => {
              ensureProfile(agent);
              return readVersion(file, args, cwd, { ...env, ...spawnEnv });
            },
            spawn: (cwd, sessionId, ephemeral, forkFrom) => {
              ensureProfile(agent);
              return {
                command: file,
                args: [
                  ...args,
                  "--mode",
                  "rpc",
                  ...(ephemeral
                    ? ["--no-session", "--no-tools", "--no-context-files"]
                    : ["--session-dir", piSessionDir, "--session-id", sessionId]),
                  ...(ephemeral || forkFrom === undefined ? [] : ["--fork", forkFrom]),
                ],
                cwd,
                ...extraEnv,
              };
            },
            mcpExtension: () => writePiMcpExtension(piExtensionDir),
          })
        : createAcpAdapter({
            connect: (cwd) => {
              ensureProfile(agent);
              return { command: file, args, cwd, ...extraEnv };
            },
            // deepseek-acp 0.14.0 的"下一步建议"预测取样与下一条 prompt 争抢同一个 agent 循环:
            // 实测 probe 出现过下一条 prompt 无限期挂起(0.14.0 实测 1 次、6 次未复现,属上游竞态),
            // 而 zulv 的排队消息会在回合结束瞬间立即发出、正中竞态窗口,上游修复前不对它声明
            promptSuggestions: () => !deepseekBased(agent) && getPromptSuggestions(db),
            // 插件的 SSE 服务:Codex、opencode 2 和 DeepSeek 收到会让整个 session/new 失败(源码核对),
            // opencode 1.x 本来能用,按 opencode 一起关掉,免得按版本猜
            ...(codexBased(agent) || opencodeBased(agent) || deepseekBased(agent)
              ? { mcpSse: false }
              : {}),
            ...(turnUsageMode(agent) === undefined ? {} : { turnUsage: turnUsageMode(agent)! }),
            ...(contextInspectOf(agent) === undefined
              ? {}
              : { contextInspect: contextInspectOf(agent)! }),
            ...(branchingOf(agent) === undefined ? {} : { branching: branchingOf(agent)! }),
            ...(codexBased(agent) ? { planUpdates: true, subagents: true } : {}),
            ...(goalStopOf(agent) === undefined ? {} : { goalStop: goalStopOf(agent)! }),
            ...(opencodeBased(agent) || vibeBased(agent) ? { quietTurns: true } : {}),
            ...(vibeBased(agent) ? { vibeCompaction: true } : {}),
            ...(deepseekBased(agent) ? { terminalOutput: true } : {}),
            ...(kiroBased(agent)
              ? { kiroAutopilot: true, kiroContext: true, kiroCredits: true }
              : {}),
            ...(qoderBased(agent) ? { qoderCredits: true } : {}),
            ...(droidBased(agent)
              ? { droidSessionsDir: droidSessionsDir({ ...env, ...spawnEnv }) }
              : {}),
            ...(fxBased(agent) ? { modePersistsGlobally: true } : {}),
            ...(grokBased(agent)
              ? {
                  imageFileResults: {
                    // 生成的图落在 GROK_HOME(账号隔离时可能被 profile 改写)下的 agent-host 目录里
                    roots: [spawnEnv.GROK_HOME ?? env.GROK_HOME ?? join(homedir(), ".grok")],
                  },
                }
              : {}),
          });
    adapters.set(agent.id, { key, adapter });
    return adapter;
  }

  const keyOf = (agent: AgentDef): string =>
    `${agent.kind}\0${launchCommand(agent).join("\0")}\0${envKey(launchEnv(agent))}`;

  /** 出现在设置列表里:额外实例总是;默认槽要默认开着,或用户开过、改过(有设置行)。 */
  const listedOf = (agent: AgentDef): boolean =>
    !agent.builtin || agent.enabledByDefault || settingsRow(agent.id) !== undefined;

  /** 状态:关着、没装(每次现算)优先,其次是上次检查的结果;还没检查过就当作好的(装着就行),等第一次检查来修正。 */
  function healthOf(agent: AgentDef): HealthView {
    const cached = healths.get(agent.id);
    const last = cached?.key === keyOf(agent) ? cached.health : undefined;
    const base = {
      auth: last?.auth ?? ("unknown" as const),
      ...(last?.account === undefined ? {} : { account: last.account }),
      version: isDemo(agent) ? DEMO_AGENT_VERSION : (last?.version ?? null),
      checkedAt: last?.checkedAt ?? null,
    };
    if (!isEnabled(agent.id)) return { ...base, status: "disabled" };
    if (!availableOf(agent))
      return {
        status: "error",
        auth: "unknown",
        version: null,
        message: `Command not found: ${agent.command[0] ?? ""}`,
        checkedAt: base.checkedAt,
      };
    if (last === undefined) return { ...base, status: "ready" };
    return { ...base, status: last.status, ...(last.message ? { message: last.message } : {}) };
  }

  const enrichmentOf = (agent: AgentDef): ModelEnrichment | undefined => {
    const groupOf = modelGrouperOf(agent);
    const nameOf = modelNamerOf(agent);
    const fusionOf = modelFusionOf(agent);
    const pricingOf = modelPricingOf(agent);
    const freeOf = modelFreeOf(agent);
    const capabilitiesOf = modelCapabilitiesOf(agent);
    const extraCostOf = modelExtraCostOf(agent);
    const orderThinkingLevels = modelThinkingLevelsOrderOf(agent);
    const planRules = modelPlanRulesOf(agent);
    if (
      modelCatalog === undefined &&
      groupOf === undefined &&
      nameOf === undefined &&
      fusionOf === undefined &&
      pricingOf === undefined &&
      freeOf === undefined &&
      capabilitiesOf === undefined &&
      extraCostOf === undefined &&
      orderThinkingLevels === undefined &&
      planRules === undefined
    )
      return undefined;
    return {
      catalog: modelCatalog,
      providers: agent.catalogProviders,
      groupOf,
      nameOf,
      fusionOf,
      pricingOf,
      freeOf,
      capabilitiesOf,
      extraCostOf,
      orderThinkingLevels,
      plans: planRules?.plans,
      requiresPlanOf: planRules?.requiresPlanOf,
    };
  };

  /** 同供应商家族下存在多个已列出实例时,为尚未保存颜色的实例按顺序分配互不重复的兜底辨识色。 */
  const resolvedColors = (agentsList: ReadonlyArray<AgentDef>): Map<string, string> => {
    const out = new Map<string, string>();
    const groups = new Map<string, AgentDef[]>();
    for (const agent of agentsList) {
      if (agent.color !== undefined) out.set(agent.id, agent.color);
      if (!listedOf(agent) || agent.source === "command") continue;
      const key = `${agent.source}:${agent.base ?? agent.id}`;
      let list = groups.get(key);
      if (list === undefined) {
        list = [];
        groups.set(key, list);
      }
      list.push(agent);
    }
    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const used = new Set<string>();
      for (const member of members) if (member.color !== undefined) used.add(member.color);
      for (const member of members) {
        if (member.color !== undefined) continue;
        const picked = pickUnusedColor(used);
        used.add(picked);
        out.set(member.id, picked);
      }
    }
    return out;
  };

  /** 适配器声明的能力(只给界面要的;原生分支是服务端内部的事);计划模式和 smart-approve 适配器不知道时用学到的(开过会话之后才有)。 */
  const capabilitiesOf = (agent: AgentDef): AgentInfo["capabilities"] => {
    const { approvals, planMode } = adapterFor(agent).capabilities;
    const known = planMode ?? learnedPlanModeSupport(db, agent.id);
    const smartApprove = learnedSmartApproveSupport(db, agent.id);
    return {
      approvals,
      ...(known === undefined ? {} : { planMode: known }),
      ...(supportsTerminalResume(agent) ? { terminalResume: true } : {}),
      ...(goalStopOf(agent) === undefined ? {} : { goal: true }),
      ...(reportsUsage(agent) ? { usageReporting: true } : {}),
      ...(smartApprove === undefined ? {} : { smartApprove }),
    };
  };

  const infoOf = (agent: AgentDef, colors?: ReadonlyMap<string, string>): AgentInfo => {
    const state = getAgentModelState(db, agent.id, enrichmentOf(agent));
    const { models, favorites } = pickerModels(state);
    const defaultModel = state.fetched?.models.find(
      (model) => model.id === state.fetched?.currentId,
    );
    const setup = setupOf(agent);
    const color = colors?.get(agent.id) ?? agent.color ?? resolvedColors(all()).get(agent.id);
    return {
      id: agent.id,
      name: agent.name,
      kind: agent.kind,
      command: isDemo(agent) ? [] : agent.command,
      builtin: agent.builtin,
      source: agent.source,
      ...(agent.base === undefined ? {} : { base: agent.base }),
      listed: listedOf(agent),
      envNames: Object.keys(agent.env),
      profile: profileViewOf(
        providerKeyOf(agent),
        agent.profile ?? DEFAULT_PROFILE,
        profileCtx(agent.id),
      ),
      ...(color === undefined ? {} : { color }),
      ...(agent.icon === undefined ? {} : { icon: agent.icon }),
      isolation: isolationInfoOf(providerKeyOf(agent)),
      installed: availableOf(agent),
      ...(isDemo(agent) || !availableOf(agent)
        ? {}
        : { origin: usingManaged(agent) ? ("managed" as const) : ("local" as const) }),
      enabled: isEnabled(agent.id),
      ...healthOf(agent),
      ...(setup === undefined ? {} : { setup }),
      capabilities: capabilitiesOf(agent),
      models,
      favoriteModels: favorites,
      ...(defaultModel === undefined ? {} : { defaultModel }),
    };
  };

  /** 能用来开新对话:开着、装着、没起不来、没确认过"没登录"。 */
  const usable = (agent: AgentDef): boolean => {
    const { status, auth } = healthOf(agent);
    return status === "ready" || (status === "warning" && auth !== "unauthenticated");
  };

  /** 开着且好的第一个(demo 只在别的都不行时才用);全都关了就退回第一个,由 decide 拒绝。 */
  function defaultId(): string {
    const enabled = all().filter((agent) => isEnabled(agent.id));
    return (
      enabled.find((agent) => !isDemo(agent) && usable(agent))?.id ??
      enabled.find(isDemo)?.id ??
      enabled[0]?.id ??
      all()[0]?.id ??
      DEMO_AGENT_ID
    );
  }

  /**
   * 按 agent 自己存的凭据判断登录状态(见 `CredentialCheck`)。它比"建得起会话"准:很多 agent
   * 没登录也能建会话,只有到第一个消息才报缺凭据;这类 agent 配了 `credentials` 就以它为准。
   */
  function withCredentials(agent: AgentDef, result: ProviderInspection): ProviderInspection {
    if (agent.credentials === undefined) return result;
    ensureProfile(agent);
    const verdict = credentialVerdict(agent.credentials, { ...env, ...launchEnv(agent) });
    if (verdict === null) return result;
    if (verdict.auth === "authenticated") return { ...result, auth: "authenticated" };
    return {
      ...result,
      auth: "unauthenticated",
      message: verdict.message ?? "The agent is not signed in.",
    };
  }

  /** 握手没能确定登录状态或账号信息时,用 agent 自己的 CLI 补问一次(Devin 的 authProbe、Codex/Kiro/Copilot 的轻量账号探测)。 */
  async function withProbe(
    agent: AgentDef,
    inspected: ProviderInspection,
  ): Promise<ProviderInspection> {
    const result = withCredentials(agent, inspected);
    if (result.auth === "unauthenticated" || result.account !== undefined) return result;
    const command = launchCommand(agent);
    const [file] = command;
    if (file === undefined) return result;
    const probe = agent.authProbe;
    ensureProfile(agent);
    const probeEnv = { ...env, ...launchEnv(agent) };
    const parsed =
      probe !== undefined
        ? (() =>
            readOutput(file, probe.args, probeEnv).then((output) => {
              const hit = output === null ? null : probe.parse(output);
              return hit === null ? null : { ...hit, login: probe.login };
            }))()
        : probeProviderAccount(providerKeyOf(agent), command, probeEnv);
    const resolved = await parsed;
    if (resolved === null) return result;
    return resolved.auth === "unauthenticated"
      ? {
          ...result,
          auth: "unauthenticated",
          message:
            resolved.login !== undefined
              ? `The agent is not signed in. Run \`${resolved.login}\` in a terminal.`
              : (result.message ?? "The agent is not signed in."),
        }
      : {
          ...result,
          auth: "authenticated",
          ...(resolved.account === undefined ? {} : { account: resolved.account }),
        };
  }

  async function check(
    agent: AgentDef,
    deep: boolean,
    deferFailure: boolean,
  ): Promise<{ info: AgentInfo; deferred: boolean }> {
    if (!isEnabled(agent.id) || !availableOf(agent) || isDemo(agent))
      return { info: infoOf(agent), deferred: false };
    const key = keyOf(agent);
    const before = healths.get(agent.id);
    let health: Health;
    try {
      const inspected = await adapterFor(agent).inspect({ cwd: tmpdir(), deep });
      const result = await withProbe(agent, inspected);
      health = {
        status: result.auth === "unauthenticated" ? "warning" : "ready",
        auth: result.auth,
        account: result.account,
        version: result.version,
        message: result.message,
        checkedAt: nowIso(),
      };
    } catch (error) {
      // 后台检查里,原本好的 agent 偶尔一次失败多半是暂时的:先不显示,让调用方稍后重查
      if (deferFailure && before?.key === key && before.health.status === "ready")
        return { info: infoOf(agent), deferred: true };
      health = {
        status: "error",
        auth: "unknown",
        account: undefined,
        version: null,
        message: brief(error),
        checkedAt: nowIso(),
      };
    }
    // 检查期间命令被改了:这份结果属于旧命令,不要覆盖
    if (key === keyOf(agent)) healths.set(agent.id, { key, health });
    return { info: infoOf(agent), deferred: false };
  }

  return {
    get(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      return agent === undefined ? null : { agent, adapter: adapterFor(agent) };
    },
    modelState(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      return getAgentModelState(db, agentId, agent === undefined ? undefined : enrichmentOf(agent));
    },
    imageInput(agentId, modelId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      return agent === undefined
        ? "unknown"
        : imageInputOf(getAgentModelState(db, agentId, enrichmentOf(agent)), modelId);
    },
    contextWindow(agentId, modelId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      return agent === undefined
        ? null
        : contextWindowOf(getAgentModelState(db, agentId, enrichmentOf(agent)), modelId);
    },
    async modelCosts(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      const probe = agent === undefined ? undefined : modelCostsProbeOf(agent);
      if (agent === undefined || probe === undefined || !availableOf(agent)) return null;
      const [command] = launchCommand(agent);
      if (command === undefined) return null;
      ensureProfile(agent);
      return probe(command, { ...env, ...launchEnv(agent) });
    },
    async modelAllowances(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      const probe = agent === undefined ? undefined : goAllowanceProbeOf(agent);
      return probe === undefined || env["ZULV_MODELS_OFFLINE"] === "1" ? null : probe();
    },
    isEnabled,
    defaultId,
    launchSpec(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined || !availableOf(agent)) return null;
      const [command, ...args] = launchCommand(agent);
      if (command === undefined) return null;
      ensureProfile(agent);
      return { kind: agent.kind, command, args, env: launchEnv(agent), key: keyOf(agent) };
    },
    list: () => {
      const agentsList = all();
      const colors = resolvedColors(agentsList);
      return {
        agents: agentsList.map((agent) => infoOf(agent, colors)),
        defaultAgentId: defaultId(),
      };
    },
    versionTargets: () =>
      all()
        .filter((agent) => listedOf(agent) && !isDemo(agent))
        .map((agent) => ({
          agentId: agent.id,
          latest: latestSourceOf(agent),
          ...(underlyingOf(agent) === undefined ? {} : { underlying: true }),
          ...adapterPackageField(agent),
        })),
    async underlyingVersion(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      const spec = agent === undefined ? undefined : underlyingOf(agent);
      if (agent === undefined || spec === undefined) return null;
      // 用户用环境变量指定了程序:适配器会用它,问它自己的版本
      const override = launchEnv(agent)[spec.executableEnv] ?? env[spec.executableEnv];
      if (override !== undefined && override.trim() !== "")
        return readBinaryVersion(override.trim());
      const [command] = launchCommand(agent);
      const path = command === undefined ? null : resolveExecutable(command, env);
      return path === null ? null : readDependencyVersion(path, spec.dependency, spec.versionField);
    },
    registryVersion: (registryId, options) => acpRegistry.version(registryId, options),
    packageTargets(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined || agent.source !== "builtin") return [];
      const specs = presetOf(agent.base ?? agent.id)?.packages;
      if (specs === undefined) return [];
      const agentEnv = launchEnv(agent);
      const underlying = underlyingOf(agent);
      return specs.map((spec): PackageTarget => {
        if (spec.locate === "launch") {
          const [command] = launchCommand(agent);
          const path = command === undefined ? null : resolveExecutable(command, env);
          const managed =
            path !== null &&
            agent.install !== undefined &&
            path === installer.managedCommand(installKeyOf(agent), agent.install);
          const override =
            underlying === undefined
              ? undefined
              : (agentEnv[underlying.executableEnv] ?? env[underlying.executableEnv])?.trim();
          const bundled =
            path === null || underlying === undefined || (override !== undefined && override !== "")
              ? null
              : readDependencyVersion(path, underlying.dependency, underlying.versionField);
          return {
            spec,
            command: path,
            managed,
            inUse: true,
            ...(bundled === null ? {} : { bundled }),
            env,
          };
        }
        const override =
          spec.locate.env === undefined
            ? undefined
            : (agentEnv[spec.locate.env] ?? env[spec.locate.env])?.trim();
        const chosen = override !== undefined && override !== "" ? override : spec.locate.bin;
        return {
          spec,
          command: resolveExecutable(chosen, env),
          managed: false,
          inUse: chosen === override,
          env,
        };
      });
    },
    quotaTargets(agentId) {
      const targets: Array<QuotaProbeTarget> = [];
      for (const agent of all()) {
        if (agentId !== undefined && agent.id !== agentId) continue;
        if (!listedOf(agent) || !isEnabled(agent.id)) continue;
        const provider = agent.base ?? agent.id;
        let command: ReadonlyArray<string>;
        if (availableOf(agent)) {
          command = launchCommand(agent);
        } else if (provider === "codex" && findExecutable("codex", env)) {
          command = ["codex"];
        } else {
          continue;
        }
        const extraEnv = launchEnv(agent);
        targets.push({
          agentId: agent.id,
          provider,
          command,
          ...(Object.keys(extraEnv).length === 0 ? {} : { env: extraEnv }),
        });
      }
      return targets;
    },
    refresh(agentId, { deep = false, deferFailure = false } = {}) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) return Promise.reject(new Error("Unknown agent."));
      // 同一个 agent 同样的检查同一时刻只做一次
      const slot = `${agentId}\0${deep}\0${deferFailure}`;
      let running = checks.get(slot);
      if (running === undefined) {
        running = check(agent, deep, deferFailure).finally(() => checks.delete(slot));
        checks.set(slot, running);
      }
      return running;
    },
    async searchRegistry(query, limit) {
      const exclude = new Set(PRESETS.flatMap((preset) => preset.registryIds ?? []));
      const cap = limit === undefined ? 20 : Math.min(Math.max(1, Math.floor(limit)), 512);
      const found = await acpRegistry.searchListings(query, { exclude, limit: 512 });
      // zulv 装得了(含这个平台有包)的才有 agent;其余照样列出,标成暂不支持;明确不支持的条目同样没有 agent
      const installable = (listing: RegistryListing): RegistryAgent | null =>
        unsupportedReasonOf(listing.id) !== undefined
          ? null
          : listing.agent !== null && runsHere(listing.agent)
            ? listing.agent
            : null;
      // 已验证的在前,其次是未验证但装得了的,最后是暂不支持的;各组内部保持搜索排序
      const tier = (listing: RegistryListing) =>
        VERIFIED_REGISTRY_IDS.has(listing.id) ? 0 : installable(listing) !== null ? 1 : 2;
      const matched = found
        .map((listing, index) => ({ listing, index }))
        .sort((a, b) => tier(a.listing) - tier(b.listing) || a.index - b.index)
        .map(({ listing }) => listing);
      const blockedOf = (agent: RegistryAgent) => installer.blocked(specOf(snapshotOf(agent)));
      const localOf = (agent: RegistryAgent | null): { command: string; path: string } | null => {
        const command = agent === null ? null : localCommandOf(agent);
        const path = command === null ? null : resolveExecutable(command, env);
        return command === null || path === null ? null : { command, path };
      };
      // 整体的提示只在一个都装不了时出(npm 缺失只挡 npx 的,预编译的另有各自的要求)
      const reasons = matched.map((listing) => {
        const agent = installable(listing);
        return agent === null ? undefined : blockedOf(agent);
      });
      const usable = matched.flatMap((listing, index) =>
        installable(listing) === null ? [] : [reasons[index]],
      );
      const unavailable =
        usable.length === 0
          ? installer.blocked()
          : usable.every((reason) => reason !== undefined)
            ? usable[0]
            : undefined;
      return {
        agents: matched.slice(0, cap).map((listing, index) => {
          const agent = installable(listing);
          const local = localOf(agent);
          const distribution = agent?.distribution ?? listing.kinds[0];
          const unsupportedReason = unsupportedReasonOf(listing.id);
          return {
            id: listing.id,
            name: listing.name,
            version: listing.version,
            description: listing.description,
            website: listing.website,
            repository: listing.repository,
            package:
              agent === null
                ? `${listing.id}@${listing.version}`
                : `${agent.package}@${agent.packageVersion}`,
            ...(distribution === undefined ? {} : { distribution }),
            verified: VERIFIED_REGISTRY_IDS.has(listing.id),
            isolation: isolationInfoOf(listing.id),
            ...(agent === null ? { supported: false } : {}),
            ...(unsupportedReason === undefined ? {} : { unavailable: unsupportedReason }),
            ...(agent?.binary === undefined ? {} : { downloadHost: downloadHostOf(agent) }),
            ...(agent !== null && lacksChecksum(agent) ? { noChecksum: true } : {}),
            ...(local === null ? {} : { local }),
            ...(reasons[index] === undefined ? {} : { unavailable: reasons[index] }),
          };
        }),
        total: matched.length,
        ...(unavailable === undefined ? {} : { unavailable }),
      };
    },
    registryInstallProgress(registryId) {
      const key = registryInstallKey(registryId);
      const progress = installer.progress(key);
      if (progress !== undefined) return progress;
      return verifying.has(key) ? { phase: "verifying", received: 0 } : null;
    },
    async prepareRegistryAgent(registryId, source) {
      const unsupported = unsupportedReasonOf(registryId);
      if (unsupported !== undefined) throw new Error(unsupported);
      // 同一个 Registry agent 已存在可用实例且调用方未指定重装来源:直接复用现有安装快照,零等待进入下一步
      if (source === undefined) {
        const existingRow = db
          .prepare(
            "SELECT install_json FROM agents WHERE source = 'registry' AND base = ? ORDER BY created_at LIMIT 1",
          )
          .get(registryId) as { install_json: string | null } | undefined;
        const existing = parseSnapshot(existingRow?.install_json ?? null);
        if (existing !== null) {
          const usable =
            existing.localCommand !== undefined
              ? findExecutable(existing.localCommand, hostEnv)
              : installer.managedCommand(registryInstallKey(registryId), specOf(existing)) !== null;
          if (usable) {
            prepared.set(registryId, existing);
            return {
              registryId,
              version: existing.version,
              package: existing.package,
              source: existing.localCommand !== undefined ? "local" : "download",
            };
          }
        }
      }
      const effectiveSource = source ?? "download";
      const agent = await acpRegistry.find(registryId, { fresh: true });
      if (agent === null)
        throw new Error(
          "This agent is not in the ACP Registry (or has no distribution zulv can install).",
        );
      if (!runsHere(agent))
        throw new Error(`There is no build for ${platformTarget() ?? process.platform}.`);
      const key = registryInstallKey(registryId);
      if (effectiveSource === "local") {
        // 不下载:用服务端 PATH 里已有的程序加 Registry 给的启动参数,先握手确认它真的会说 ACP
        const name = localCommandOf(agent);
        const path = name === null ? null : resolveExecutable(name, env);
        if (name === null || path === null)
          throw new Error("This provider is not installed on the server.");
        const local = { ...snapshotOf(agent), localCommand: name };
        verifying.add(key);
        try {
          await createAcpAdapter({
            connect: (cwd) => ({
              command: path,
              args: launchArgsOf(local),
              cwd,
              ...(Object.keys(local.env).length === 0 ? {} : { env: local.env }),
            }),
          }).inspect({ cwd: tmpdir(), deep: false });
        } catch (error) {
          throw new Error(
            `${path} could not start as an ACP agent: ${(error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").trim().slice(-400)}`,
          );
        } finally {
          verifying.delete(key);
        }
        prepared.set(registryId, local);
        return { registryId, version: local.version, package: local.package, source: "local" };
      }
      const snapshot = snapshotOf(agent);
      const spec = specOf(snapshot);
      // npm 会悄悄跳过装失败的可选依赖(例如 codex 的平台二进制包),装完就起一次确认真的能启动;
      // 起不来先清掉重装一次(多半是下载中途断了),还不行才报错,不留一份坏的安装
      let failure: unknown = null;
      for (let attempt = 0; attempt < (snapshot.binary === undefined ? 2 : 1); attempt += 1) {
        await installer.install(key, spec);
        const command = installer.managedCommand(key, spec);
        if (command === null)
          throw new Error("The package was installed, but zulv could not find its command.");
        verifying.add(key);
        try {
          await createAcpAdapter({
            connect: (cwd) => ({
              command,
              args: launchArgsOf(snapshot),
              cwd,
              ...(Object.keys(snapshot.env).length === 0 ? {} : { env: snapshot.env }),
            }),
          }).inspect({ cwd: tmpdir(), deep: false });
          failure = null;
          break;
        } catch (error) {
          failure = error;
          installer.remove(key);
        } finally {
          verifying.delete(key);
        }
      }
      if (failure !== null)
        throw new Error(
          `The agent was installed but could not start: ${(failure instanceof Error ? failure.message : String(failure)).replace(/\s+/g, " ").trim().slice(-400)}`,
        );
      prepared.set(registryId, snapshot);
      return {
        registryId,
        version: snapshot.version,
        package: snapshot.package,
        source: "download",
      };
    },
    add(input) {
      const env = cleanEnv(input.env);
      const explicitColor = normalizeColorInput(input.color);
      const name = input.name?.trim() ?? "";
      const requested = input.agentId?.trim();
      /** 为同供应商家族的新增实例挑选未用过的颜色,并顺便给还没有颜色的首份已列出实例补上起始色。 */
      const assignFamilyColor = (source: "builtin" | "registry", base: string): string | null => {
        const siblings = all().filter(
          (candidate) =>
            listedOf(candidate) &&
            candidate.source === source &&
            (candidate.base ?? candidate.id) === base,
        );
        if (explicitColor !== null) return explicitColor;
        if (siblings.length === 0) return null;
        const used = new Set<string>();
        for (const sibling of siblings) if (sibling.color !== undefined) used.add(sibling.color);
        for (const sibling of siblings) {
          if (sibling.color !== undefined) continue;
          const firstColor = pickUnusedColor(used);
          used.add(firstColor);
          if (sibling.builtin) {
            db.prepare(
              `INSERT INTO agent_settings (agent_id, enabled, color) VALUES (?, ?, ?)
               ON CONFLICT(agent_id) DO UPDATE SET color = excluded.color`,
            ).run(sibling.id, isEnabled(sibling.id) ? 1 : 0, firstColor);
          } else {
            db.prepare("UPDATE agents SET color = ? WHERE agent_id = ?").run(
              firstColor,
              sibling.id,
            );
          }
        }
        return pickUnusedColor(used);
      };
      const taken = (id: string) =>
        presetOf(id) !== undefined || custom().some((agent) => agent.id === id);
      /** 没给 ID 时按 Registry id 推一个能用的。 */
      const deriveId = (registryId: string) => {
        const slug = registryId
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "_")
          .replace(/^_+|_+$/g, "");
        const stem = /^[a-z]/.test(slug) ? slug : `acp_${slug}`;
        let candidate = stem.slice(0, 64);
        for (let n = 2; taken(candidate); n += 1) candidate = `${stem.slice(0, 60)}_${n}`;
        return candidate;
      };
      const checkId = (id: string) => {
        if (!AGENT_ID_PATTERN.test(id))
          throw new Error(
            "The ID must start with a letter and use only letters, digits, '-' or '_' (64 characters at most).",
          );
        if (taken(id)) throw new Error(`An instance named '${id}' already exists.`);
      };
      if (input.source === "builtin") {
        const preset = presetOf(input.base);
        if (preset === undefined) throw new Error("Unknown built-in provider.");
        // 启用默认槽:不新建行,只开启并记下环境变量、隔离配置与颜色
        if (requested === undefined || requested === preset.id) {
          const profile = normalizeProfile(input.profile, {
            providerKey: preset.id,
            builtin: true,
          });
          const profileJson = profile.mode === "default" ? null : JSON.stringify(profile);
          db.prepare(
            `INSERT INTO agent_settings (agent_id, enabled, env_json, profile_json, color) VALUES (?, 1, ?, ?, ?)
             ON CONFLICT(agent_id) DO UPDATE SET enabled = 1, env_json = excluded.env_json, profile_json = excluded.profile_json, color = COALESCE(excluded.color, agent_settings.color)`,
          ).run(preset.id, JSON.stringify(env), profileJson, explicitColor);
          if (profile.mode !== "default")
            materializeProfile(preset.id, profile, profileCtx(preset.id));
          adapters.delete(preset.id);
          healths.delete(preset.id);
          return infoOf(all().find((agent) => agent.id === preset.id)!);
        }
        if (preset.id === DEMO_AGENT_ID) throw new Error("The demo provider cannot be duplicated.");
        checkId(requested);
        const profile = normalizeProfile(input.profile, {
          providerKey: preset.id,
          builtin: false,
        });
        const profileJson = profile.mode === "default" ? null : JSON.stringify(profile);
        const color = assignFamilyColor("builtin", preset.id);
        db.prepare(
          `INSERT INTO agents (agent_id, name, kind, command_json, created_at, source, base, env_json, profile_json, color)
           VALUES (?, ?, ?, '[]', ?, 'builtin', ?, ?, ?, ?)`,
        ).run(
          requested,
          name === "" ? preset.name : name,
          preset.kind,
          nowIso(),
          preset.id,
          JSON.stringify(env),
          profileJson,
          color,
        );
        if (profile.mode !== "default")
          materializeProfile(preset.id, profile, profileCtx(requested));
        return infoOf(custom().find((agent) => agent.id === requested)!);
      }
      if (input.source === "registry") {
        const registryId = input.base ?? "";
        const unsupported = unsupportedReasonOf(registryId);
        if (unsupported !== undefined) throw new Error(unsupported);
        const existingRow = db
          .prepare(
            "SELECT install_json FROM agents WHERE source = 'registry' AND base = ? ORDER BY created_at LIMIT 1",
          )
          .get(registryId) as { install_json: string | null } | undefined;
        const snapshot =
          prepared.get(registryId) ?? parseSnapshot(existingRow?.install_json ?? null);
        if (snapshot === null || snapshot === undefined)
          throw new Error("Prepare this agent before adding it.");
        const available =
          snapshot.localCommand !== undefined
            ? findExecutable(snapshot.localCommand, hostEnv)
            : installer.managedCommand(registryInstallKey(registryId), specOf(snapshot)) !== null;
        if (!available) throw new Error("The agent is not installed; prepare it again.");
        const id = requested ?? deriveId(registryId);
        checkId(id);
        const profile = normalizeProfile(input.profile, {
          providerKey: registryId,
          builtin: false,
        });
        const profileJson = profile.mode === "default" ? null : JSON.stringify(profile);
        const color = assignFamilyColor("registry", registryId);
        db.prepare(
          `INSERT INTO agents (agent_id, name, kind, command_json, created_at, source, base, install_json, env_json, profile_json, color)
           VALUES (?, ?, 'acp', '[]', ?, 'registry', ?, ?, ?, ?, ?)`,
        ).run(
          id,
          name === "" ? snapshot.name : name,
          nowIso(),
          registryId,
          JSON.stringify(snapshot),
          JSON.stringify(env),
          profileJson,
          color,
        );
        if (profile.mode !== "default") materializeProfile(registryId, profile, profileCtx(id));
        return infoOf(custom().find((agent) => agent.id === id)!);
      }
      if (input.source === "command") {
        normalizeProfile(input.profile, { providerKey: null, builtin: false });
        const parts = splitCommand(input.command);
        if (name === "") throw new Error("The agent needs a name.");
        if (parts.length === 0) throw new Error("The agent needs a command.");
        const id = requested ?? randomUUID();
        if (requested !== undefined) checkId(id);
        db.prepare(
          `INSERT INTO agents (agent_id, name, kind, command_json, created_at, source, env_json, color)
           VALUES (?, ?, ?, ?, ?, 'command', ?, ?)`,
        ).run(
          id,
          name,
          input.kind ?? "acp",
          JSON.stringify(parts),
          nowIso(),
          JSON.stringify(env),
          explicitColor,
        );
        return infoOf(custom().find((agent) => agent.id === id)!);
      }
      throw new Error("Unsupported provider source.");
    },
    save({ agentId, name, kind, command }) {
      const trimmed = name.trim();
      if (trimmed === "") throw new Error("The agent needs a name.");
      if (agentId === undefined) {
        const parts = splitCommand(command);
        if (parts.length === 0) throw new Error("The agent needs a command.");
        const id = randomUUID();
        db.prepare(
          "INSERT INTO agents (agent_id, name, kind, command_json, created_at) VALUES (?, ?, ?, ?, ?)",
        ).run(id, trimmed, kind, JSON.stringify(parts), nowIso());
        return infoOf(custom().find((agent) => agent.id === id)!);
      }
      const existing = custom().find((agent) => agent.id === agentId);
      if (existing === undefined)
        throw new Error(
          presetOf(agentId) !== undefined ? "Built-in agents cannot be changed." : "Unknown agent.",
        );
      if (existing.kind !== kind) throw new Error("An agent's kind cannot be changed.");
      // 基于预设和 Registry 的实例只能改名字,命令跟着来源走
      if (existing.source !== "command") {
        db.prepare("UPDATE agents SET name = ? WHERE agent_id = ?").run(trimmed, agentId);
        return infoOf(custom().find((agent) => agent.id === agentId)!);
      }
      const parts = splitCommand(command);
      if (parts.length === 0) throw new Error("The agent needs a command.");
      db.prepare("UPDATE agents SET name = ?, command_json = ? WHERE agent_id = ?").run(
        trimmed,
        JSON.stringify(parts),
        agentId,
      );
      return infoOf(custom().find((agent) => agent.id === agentId)!);
    },
    getEnv(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      return agent.env;
    },
    setEnv(agentId, env) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      const json = JSON.stringify(cleanEnv(env));
      if (agent.builtin)
        db.prepare(
          `INSERT INTO agent_settings (agent_id, enabled, env_json) VALUES (?, ?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET env_json = excluded.env_json`,
        ).run(agentId, isEnabled(agentId) ? 1 : 0, json);
      else db.prepare("UPDATE agents SET env_json = ? WHERE agent_id = ?").run(json, agentId);
      adapters.delete(agentId);
      healths.delete(agentId);
      return infoOf(all().find((candidate) => candidate.id === agentId)!);
    },
    setProfile(agentId, rawProfile) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      const providerKey = providerKeyOf(agent);
      const profile = normalizeProfile(rawProfile, { providerKey, builtin: agent.builtin });
      const json = profile.mode === "default" ? null : JSON.stringify(profile);
      if (agent.builtin)
        db.prepare(
          `INSERT INTO agent_settings (agent_id, enabled, profile_json) VALUES (?, ?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET profile_json = excluded.profile_json`,
        ).run(agentId, isEnabled(agentId) ? 1 : 0, json);
      else db.prepare("UPDATE agents SET profile_json = ? WHERE agent_id = ?").run(json, agentId);
      if (profile.mode !== "default") materializeProfile(providerKey, profile, profileCtx(agentId));
      adapters.delete(agentId);
      healths.delete(agentId);
      return infoOf(all().find((candidate) => candidate.id === agentId)!);
    },
    setColor(agentId, rawColor) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      const color = normalizeColorInput(rawColor);
      if (agent.builtin)
        db.prepare(
          `INSERT INTO agent_settings (agent_id, enabled, color) VALUES (?, ?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET color = excluded.color`,
        ).run(agentId, isEnabled(agentId) ? 1 : 0, color);
      else db.prepare("UPDATE agents SET color = ? WHERE agent_id = ?").run(color, agentId);
      return infoOf(all().find((candidate) => candidate.id === agentId)!);
    },
    setIcon(agentId, rawIcon) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      const icon = normalizeIconInput(rawIcon);
      if (agent.builtin)
        db.prepare(
          `INSERT INTO agent_settings (agent_id, enabled, icon) VALUES (?, ?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET icon = excluded.icon`,
        ).run(agentId, isEnabled(agentId) ? 1 : 0, icon);
      else db.prepare("UPDATE agents SET icon = ? WHERE agent_id = ?").run(icon, agentId);
      return infoOf(all().find((candidate) => candidate.id === agentId)!);
    },
    remove(agentId) {
      if (presetOf(agentId) !== undefined) {
        // 默认槽:重置到出厂状态(开关、环境变量、目录配置),模型设置保留
        db.prepare("DELETE FROM agent_settings WHERE agent_id = ?").run(agentId);
        adapters.delete(agentId);
        healths.delete(agentId);
        return;
      }
      const removed = custom().find((agent) => agent.id === agentId);
      if (db.prepare("DELETE FROM agents WHERE agent_id = ?").run(agentId).changes === 0)
        throw new Error("Unknown agent.");
      if (removed?.profile?.mode === "managed") removeManagedProfileDir(agentId, profilesDir);
      // Registry agent 没有别的实例在用了,就把装的那份一起删掉
      if (
        removed?.source === "registry" &&
        !custom().some((agent) => agent.source === "registry" && agent.base === removed.base)
      )
        try {
          installer.remove(registryInstallKey(removed.base ?? ""));
        } catch {
          // 还在安装:留着,不挡删除
        }
      adapters.delete(agentId);
      healths.delete(agentId);
      deleteAgentModels(db, agentId);
      db.prepare("DELETE FROM agent_settings WHERE agent_id = ?").run(agentId);
      db.prepare("DELETE FROM agent_commands WHERE agent_id = ?").run(agentId);
    },
    async install(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      if (agent.install === undefined) throw new Error("zulv cannot install this provider.");
      const key = installKeyOf(agent);
      if (upgrades.has(key)) throw new Error("An upgrade is running; cancel it first.");
      await installer.install(key, agent.install);
      // 装好后马上检查一次:拿版本,确认能起来
      let { info } = await check(agent, false, false);
      // 起不来多半是 npm 悄悄跳过了装失败的可选依赖(平台二进制包):清掉重装一次
      if (info.enabled && info.status === "error") {
        installer.remove(key);
        await installer.install(key, agent.install);
        info = (await check(agent, false, false)).info;
      }
      return info;
    },
    toolInstalls() {
      const used = new Map<string, { name: string; versions: Set<string> }>();
      const entry = (key: string, name: string) => {
        const found = used.get(key) ?? { name, versions: new Set<string>() };
        used.set(key, found);
        return found;
      };
      for (const agent of all()) {
        if (agent.install === undefined) continue;
        const key = installKeyOf(agent);
        const { versions } = entry(key, agent.name);
        if (installer.managedCommand(key, agent.install) !== null)
          versions.add(agent.install.version);
      }
      // 快照读不出来的 Registry 实例不在 all() 里,它的目录也别当成没人要的
      const rows = db
        .prepare("SELECT name, base FROM agents WHERE source = 'registry' AND base IS NOT NULL")
        .all() as { name: string; base: string }[];
      for (const row of rows) entry(registryInstallKey(row.base), row.name);
      return {
        dir: toolsDir,
        used,
        busy: (key) => installer.installing(key) || upgrades.has(key),
      };
    },
    cancelInstall(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      const key = installKeyOf(agent);
      const running = upgrades.get(key);
      if (running !== undefined) running.cancelled = true;
      installer.cancel(key);
      return infoOf(agent);
    },
    removeInstall(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      if (agent.install === undefined) throw new Error("zulv did not install this provider.");
      const key = installKeyOf(agent);
      if (upgrades.has(key)) throw new Error("An upgrade is running; cancel it first.");
      installer.remove(key);
      if (agent.source === "builtin")
        db.prepare("DELETE FROM agent_installs WHERE install_key = ?").run(key);
      for (const sibling of all())
        if (installKeyOf(sibling) === key) {
          adapters.delete(sibling.id);
          healths.delete(sibling.id);
        }
      return infoOf(all().find((candidate) => candidate.id === agentId) ?? agent);
    },
    upgrade(agentId) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) return Promise.reject(new Error("Unknown agent."));
      if (agent.install === undefined)
        return Promise.reject(new Error("zulv cannot upgrade this provider."));
      if (!usingManaged(agent))
        return Promise.reject(new Error("This provider is not managed by zulv."));
      if (!canUpgradeSource(agent))
        return Promise.reject(new Error("This provider has no upgrade source."));
      const key = installKeyOf(agent);
      const running = upgrades.get(key);
      if (running !== undefined) return running.promise;

      const entry = {
        promise: undefined as unknown as Promise<{
          readonly info: AgentInfo;
          readonly upgraded: boolean;
          readonly version: string;
        }>,
        cancelled: false,
      };
      const checkCancelled = () => {
        if (entry.cancelled) throw new Error("Install cancelled.");
      };
      const sameOrOlder = (nextVersion: string, currentVersion: string): boolean => {
        if (nextVersion === currentVersion) return true;
        const order = compareVersions(nextVersion, currentVersion);
        return order !== null && order <= 0;
      };

      const verifyAcpLaunch = async (
        command: string,
        args: ReadonlyArray<string>,
        spawnEnv: AgentEnv,
      ) => {
        await createAcpAdapter({
          connect: (cwd) => ({ command, args, cwd, env: { ...env, ...spawnEnv } }),
        }).inspect({ cwd: tmpdir(), deep: false });
      };

      const invalidateSiblings = () => {
        for (const sibling of all())
          if (installKeyOf(sibling) === key) {
            adapters.delete(sibling.id);
            healths.delete(sibling.id);
          }
      };

      const runUpgrade = async (): Promise<{
        readonly info: AgentInfo;
        readonly upgraded: boolean;
        readonly version: string;
      }> => {
        const currentInstall = agent.install!;
        const spawnEnv = launchEnv(agent);

        if (agent.source === "registry") {
          const registryId = agent.base!;
          const latest = await acpRegistry.find(registryId, { fresh: true });
          if (latest === null)
            throw new Error(
              "This agent is no longer available in the ACP Registry (or has no distribution zulv can install).",
            );
          if (!runsHere(latest))
            throw new Error(`There is no build for ${platformTarget() ?? process.platform}.`);
          const nextSnapshot = snapshotOf(latest);
          if (sameOrOlder(nextSnapshot.version, currentInstall.version)) {
            upgrades.delete(key);
            return { info: infoOf(agent), upgraded: false, version: currentInstall.version };
          }
          checkCancelled();
          const nextSpec = specOf(nextSnapshot);
          let failure: unknown = null;
          for (let attempt = 0; attempt < (nextSpec.binary === undefined ? 2 : 1); attempt += 1) {
            checkCancelled();
            await installer.install(key, nextSpec, { keepPrevious: true });
            const command = installer.managedCommand(key, nextSpec);
            if (command === null)
              throw new Error("The package was installed, but zulv could not find its command.");
            try {
              await verifyAcpLaunch(command, launchArgsOf(nextSnapshot), {
                ...nextSnapshot.env,
                ...agent.env,
              });
              failure = null;
              break;
            } catch (error) {
              failure = error;
              installer.removeVersion(key, nextSpec.version);
            }
          }
          if (failure !== null)
            throw new Error(
              `The upgraded agent could not start: ${(failure instanceof Error ? failure.message : String(failure)).replace(/\s+/g, " ").trim().slice(-400)}`,
            );
          db.prepare(
            "UPDATE agents SET install_json = ? WHERE source = 'registry' AND base = ?",
          ).run(JSON.stringify(nextSnapshot), registryId);
          installer.prune(key, nextSpec.version);
          invalidateSiblings();
          upgrades.delete(key);
          const refreshed = all().find((candidate) => candidate.id === agentId)!;
          const { info } = await check(refreshed, false, false);
          return { info, upgraded: true, version: nextSpec.version };
        }

        // 内置预设:二进制包走 ACP Registry,npm 包走 npm latest
        const preset = presetOf(agent.base ?? agent.id);
        const baseInstall = preset?.install ?? currentInstall;
        let nextSpec: InstallSpec;
        let launchArgs: ReadonlyArray<string> = agent.command.slice(1);

        if (currentInstall.binary !== undefined) {
          const registryId = registryIdOf(agent);
          if (registryId === null) throw new Error("This provider has no upgrade source.");
          const latest = await acpRegistry.findBinary(registryId, { fresh: true });
          if (latest === null)
            throw new Error(`The ACP Registry has no binary distribution for ${registryId}.`);
          const targetKey = platformTarget();
          const target = targetKey === null ? undefined : latest.binary[targetKey];
          if (target === undefined)
            throw new Error(`There is no build for ${targetKey ?? process.platform}.`);
          if (sameOrOlder(latest.version, currentInstall.version)) {
            upgrades.delete(key);
            return { info: infoOf(agent), upgraded: false, version: currentInstall.version };
          }
          nextSpec = { ...baseInstall, version: latest.version, binary: latest.binary };
          if (target.args !== undefined) launchArgs = target.args;
        } else {
          const latestVersion = await lookupNpmLatest(currentInstall.package);
          if (sameOrOlder(latestVersion, currentInstall.version)) {
            upgrades.delete(key);
            return { info: infoOf(agent), upgraded: false, version: currentInstall.version };
          }
          nextSpec = { ...baseInstall, version: latestVersion };
        }

        const attempts = nextSpec.binary === undefined ? 2 : 1;
        let failure: unknown = null;
        for (let attempt = 0; attempt < attempts; attempt += 1) {
          checkCancelled();
          await installer.install(key, nextSpec, { keepPrevious: true });
          const command = installer.managedCommand(key, nextSpec);
          if (command === null)
            throw new Error("The package was installed, but zulv could not find its command.");
          try {
            await verifyAcpLaunch(command, launchArgs, spawnEnv);
            failure = null;
            break;
          } catch (error) {
            failure = error;
            installer.removeVersion(key, nextSpec.version);
          }
        }
        if (failure !== null)
          throw new Error(
            `The upgraded agent could not start: ${(failure instanceof Error ? failure.message : String(failure)).replace(/\s+/g, " ").trim().slice(-400)}`,
          );

        db.prepare(
          `INSERT INTO agent_installs (install_key, spec_json, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(install_key) DO UPDATE SET spec_json = excluded.spec_json, updated_at = excluded.updated_at`,
        ).run(key, JSON.stringify(nextSpec), nowIso());
        installer.prune(key, nextSpec.version);
        invalidateSiblings();
        upgrades.delete(key);
        const refreshed = all().find((candidate) => candidate.id === agentId)!;
        const { info } = await check(refreshed, false, false);
        return { info, upgraded: true, version: nextSpec.version };
      };

      const task = runUpgrade().finally(() => upgrades.delete(key));
      (entry as { promise: typeof task }).promise = task;
      upgrades.set(key, entry);
      return task;
    },
    setEnabled(agentId, enabled) {
      const agent = all().find((candidate) => candidate.id === agentId);
      if (agent === undefined) throw new Error("Unknown agent.");
      db.prepare(
        `INSERT INTO agent_settings (agent_id, enabled) VALUES (?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET enabled = excluded.enabled`,
      ).run(agentId, enabled ? 1 : 0);
      return infoOf(agent);
    },
    reorder(agentIds) {
      const known = new Set(all().map((agent) => agent.id));
      if (new Set(agentIds).size !== agentIds.length) throw new Error("Duplicate agent id.");
      for (const id of agentIds) if (!known.has(id)) throw new Error(`Unknown agent: ${id}`);
      // 没提到的接在后面,这样下次排序时它们的相对位置不变
      const rest = all()
        .map((agent) => agent.id)
        .filter((id) => !agentIds.includes(id));
      db.prepare(
        `INSERT INTO meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(ORDER_KEY, JSON.stringify([...agentIds, ...rest]));
      const agentsList = all();
      const colors = resolvedColors(agentsList);
      return {
        agents: agentsList.map((agent) => infoOf(agent, colors)),
        defaultAgentId: defaultId(),
      };
    },
  };
}
