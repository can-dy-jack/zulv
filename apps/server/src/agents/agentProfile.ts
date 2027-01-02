import { existsSync, mkdirSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { AgentEnv, AgentIsolationInfo, AgentProfile, AgentProfileView } from "@zulv/contracts";
import { linkIfAbsent, mirrorHome, readSymlinkTarget } from "./homeMirror.ts";

/**
 * Provider 账号配置目录隔离引擎:
 * 底层仍是一维实例模型,但在实例之上提供结构化的 `AgentProfile`:
 * - `default`: 沿用系统默认目录,不注入隔离变量;
 * - `managed`: 在 `<profilesDir>/<agentId>` 下自动建独立目录,删除实例时一并清理;
 * - `custom`:  指向用户已有的目录(支持 `~` 展开),删除实例时绝不动磁盘目录。
 * 支持 `shareConfig` 的 Provider 只对显式白名单里的用户配置文件/目录建立软链,
 * 绝不软链凭据、SQLite 状态库、锁文件或会话目录,避免串号或数据库损坏。
 */

interface DirIsolationSpec {
  readonly kind: "dir";
  readonly envVar: string;
  readonly defaultSubpath: ReadonlyArray<string>;
  readonly defaultDir: string;
  /** 允许在 `shareConfig: true` 时从默认目录软链共享的顶层文件/目录名。 */
  readonly sharedEntries: ReadonlyArray<string>;
}

interface XdgIsolationSpec {
  readonly kind: "xdg";
  readonly envVar: string;
  readonly defaultSubpath: ReadonlyArray<string>;
  readonly defaultDir: string;
}

interface CopilotIsolationSpec {
  readonly kind: "copilot";
  readonly envVar: string;
  readonly defaultSubpath: ReadonlyArray<string>;
  readonly defaultDir: string;
}

/** 凭据位置只认 `HOME` 的 CLI:整个主目录换成影子目录(见 `homeMirror.ts`)。只在 macOS 上核对过。 */
interface HomeIsolationSpec {
  readonly kind: "home";
  readonly envVar: "HOME";
  readonly defaultSubpath: ReadonlyArray<string>;
  readonly defaultDir: string;
  /** 不链的路径(相对主目录):配置目录和存凭据、状态的数据目录。 */
  readonly configDir: ReadonlyArray<string>;
  readonly dataDir: ReadonlyArray<string>;
  /** 数据目录里可以各账号共用的程序文件。 */
  readonly sharedData: ReadonlyArray<string>;
  /** `shareConfig: true` 时从默认配置目录软链共享的文件/目录。 */
  readonly sharedEntries: ReadonlyArray<string>;
}

export type IsolationSpec =
  | DirIsolationSpec
  | XdgIsolationSpec
  | CopilotIsolationSpec
  | HomeIsolationSpec;

/** Kiro 的账号数据目录(相对主目录)。 */
export const KIRO_DATA_PATH = ["Library", "Application Support", "kiro-cli"] as const;

// kiro-cli 3.14.0 实测:`KIRO_HOME`、`KIRO_DATA_DIR` 都分不开登录,只有 `HOME` 可以
const KIRO_ISOLATION: HomeIsolationSpec = {
  kind: "home",
  envVar: "HOME",
  defaultSubpath: [".kiro"],
  defaultDir: "~/.kiro",
  configDir: [".kiro"],
  dataDir: KIRO_DATA_PATH,
  // 解包出来的运行时,几百 MB
  sharedData: ["runtime"],
  // sessions/、identities/、memories/、logs/ 等留在独立目录里;`settings/cli.json` 里有 CLI 会回写的状态,不链
  sharedEntries: [
    "steering",
    "skills",
    "agents",
    "hooks",
    "powers",
    "settings/mcp.json",
    "settings/permissions.yaml",
  ],
};

const VIBE_ISOLATION: IsolationSpec = {
  kind: "dir",
  envVar: "VIBE_HOME",
  defaultSubpath: [".vibe"],
  defaultDir: "~/.vibe",
  // `.env`、`oidc_tokens.json`、`auth_mechanism.json`、`mcp_oauth_tokens.json`、logs/ 等留在独立目录里
  sharedEntries: ["config.toml", "agents", "skills", "prompts"],
};

const ISOLATION_SPECS: Readonly<Record<string, IsolationSpec>> = {
  qoder: {
    kind: "dir",
    envVar: "QODER_CONFIG_DIR",
    defaultSubpath: [".qoder"],
    defaultDir: "~/.qoder",
    // `.auth`、projects/、tasks/、logs/、plugins/ 等留在独立目录里(plugins 带缓存和数据);
    // settings.json 里只有偏好、信任目录和插件开关,不含凭据
    sharedEntries: ["settings.json", "agents", "skills", "commands", "hooks"],
  },
  "qoder-cn": {
    kind: "dir",
    envVar: "QODERCN_CONFIG_DIR",
    defaultSubpath: [".qoder-cn"],
    defaultDir: "~/.qoder-cn",
    sharedEntries: ["settings.json", "agents", "skills", "commands", "hooks"],
  },
  claude: {
    kind: "dir",
    envVar: "CLAUDE_CONFIG_DIR",
    defaultSubpath: [".claude"],
    defaultDir: "~/.claude",
    // `.claude.json`、`.credentials.json`、projects/ 等留在独立目录里;macOS Keychain 由 Claude 按路径哈希隔离
    sharedEntries: ["CLAUDE.md", "commands", "agents", "skills", "hooks", "settings.json"],
  },
  codex: {
    kind: "dir",
    envVar: "CODEX_HOME",
    defaultSubpath: [".codex"],
    defaultDir: "~/.codex",
    // `auth.json`、`auth.lock`、sessions/、*.sqlite* 等留在独立目录里;macOS Keychain 由 Codex 按 CODEX_HOME 哈希隔离
    sharedEntries: ["config.toml", "AGENTS.md", "skills", "prompts", "rules"],
  },
  pi: {
    kind: "dir",
    envVar: "PI_CODING_AGENT_DIR",
    defaultSubpath: [".pi", "agent"],
    defaultDir: "~/.pi/agent",
    // `auth.json` 留在独立目录里
    sharedEntries: ["settings.json", "models.json", "extensions", "skills", "prompts", "themes"],
  },
  opencode: {
    kind: "xdg",
    envVar: "XDG_DATA_HOME",
    defaultSubpath: [".local", "share", "opencode"],
    defaultDir: "~/.local/share/opencode",
  },
  grok: {
    kind: "dir",
    envVar: "GROK_HOME",
    defaultSubpath: [".grok"],
    defaultDir: "~/.grok",
    sharedEntries: ["config.toml"],
  },
  vibe: VIBE_ISOLATION,
  "mistral-vibe": VIBE_ISOLATION,
  "github-copilot-cli": {
    kind: "copilot",
    envVar: "COPILOT_HOME",
    defaultSubpath: [".copilot"],
    defaultDir: "~/.copilot",
  },
  kiro: KIRO_ISOLATION,
};

const SAFE_AGENT_ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const MAX_PATH_LENGTH = 1024;
const WINDOWS_DRIVE = /^[A-Za-z]:[\\/]/;

export const DEFAULT_PROFILE: AgentProfile = { mode: "default" };

export function isolationSpecOf(
  providerKey: string | null | undefined,
  platform: NodeJS.Platform = process.platform,
): IsolationSpec | undefined {
  if (providerKey === undefined || providerKey === null) return undefined;
  const spec = ISOLATION_SPECS[providerKey];
  return spec?.kind === "home" && platform !== "darwin" ? undefined : spec;
}

const canShareConfigOf = (spec: IsolationSpec): boolean =>
  spec.kind === "xdg" ||
  ((spec.kind === "dir" || spec.kind === "home") && spec.sharedEntries.length > 0);

/** 供契约与前端展示的隔离能力描述。 */
export function isolationInfoOf(providerKey: string | null | undefined): AgentIsolationInfo {
  const spec = isolationSpecOf(providerKey);
  if (spec === undefined) return { supported: false, canShareConfig: false };
  return {
    supported: true,
    canShareConfig: canShareConfigOf(spec),
    envVar: spec.envVar,
    defaultDir: spec.defaultDir,
    ...(spec.kind === "home" ? { canImportAccounts: true } : {}),
  };
}

/** 展开开头的 `~`(支持 `~`、`~/...`、`~\...`)。 */
export function expandHomePath(raw: string, home = homedir()): string {
  if (raw === "~") return home;
  if (raw.startsWith("~/") || raw.startsWith("~\\")) return join(home, raw.slice(2));
  return raw;
}

const isAbsoluteOrHome = (raw: string): boolean =>
  raw === "~" ||
  raw.startsWith("~/") ||
  raw.startsWith("~\\") ||
  isAbsolute(raw) ||
  WINDOWS_DRIVE.test(raw);

/** 从数据库 JSON 容错解析;旧数据(null/空)视作默认模式。 */
export function parseProfile(json: string | null | undefined): AgentProfile {
  if (json === null || json === undefined || json.trim() === "") return DEFAULT_PROFILE;
  try {
    const raw = JSON.parse(json) as Partial<AgentProfile> | null;
    if (raw === null || typeof raw !== "object") return DEFAULT_PROFILE;
    if (raw.mode === "managed") {
      return {
        mode: "managed",
        ...(raw.shareConfig === true ? { shareConfig: true } : {}),
      };
    }
    if (raw.mode === "custom" && typeof raw.path === "string" && raw.path.trim() !== "") {
      return {
        mode: "custom",
        path: raw.path.trim(),
        ...(raw.shareConfig === true ? { shareConfig: true } : {}),
      };
    }
    return DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

/** 校验并规范化外部传入的 `AgentProfile`。 */
export function normalizeProfile(
  input: AgentProfile | undefined,
  options: { readonly providerKey: string | null | undefined; readonly builtin: boolean },
): AgentProfile {
  if (input === undefined || input.mode === "default") return DEFAULT_PROFILE;
  const spec = isolationSpecOf(options.providerKey);
  if (spec === undefined)
    throw new Error("This provider does not support automatic account directory isolation.");
  const share = canShareConfigOf(spec) && input.shareConfig === true;
  if (input.mode === "managed") {
    if (options.builtin)
      throw new Error("The default built-in provider cannot use a managed profile directory.");
    return {
      mode: "managed",
      ...(share ? { shareConfig: true } : {}),
    };
  }
  if (input.mode === "custom") {
    const raw = input.path?.trim() ?? "";
    if (raw === "") throw new Error("Specify a directory path for the custom profile.");
    if (raw.length > MAX_PATH_LENGTH || raw.includes("\0"))
      throw new Error("Invalid profile directory path.");
    if (!isAbsoluteOrHome(raw))
      throw new Error("The profile directory path must be absolute or start with '~'.");
    return {
      mode: "custom",
      path: raw,
      ...(share ? { shareConfig: true } : {}),
    };
  }
  throw new Error("Unsupported profile mode.");
}

export interface ProfileContext {
  readonly agentId: string;
  readonly profilesDir: string;
  readonly home?: string;
}

/** 解析当前 profile 对应的绝对目录路径;`default` 或不支持隔离返回 null。 */
export function resolveProfileDir(
  profile: AgentProfile,
  { agentId, profilesDir, home = homedir() }: ProfileContext,
): string | null {
  if (profile.mode === "default") return null;
  if (profile.mode === "managed") {
    if (!SAFE_AGENT_ID.test(agentId)) throw new Error(`Invalid agent id: ${agentId}`);
    const root = resolve(profilesDir);
    const target = resolve(root, agentId);
    if (target === root || !target.startsWith(`${root}${sep}`))
      throw new Error("Managed profile directory escaped profiles root.");
    return target;
  }
  const raw = profile.path?.trim() ?? "";
  if (raw === "") return null;
  return resolve(expandHomePath(raw, home));
}

/** 构造返回给前端的 `AgentProfileView`(附带实际生效目录)。 */
export function profileViewOf(
  providerKey: string | null | undefined,
  profile: AgentProfile,
  context: ProfileContext,
): AgentProfileView {
  const spec = isolationSpecOf(providerKey);
  if (spec === undefined || profile.mode === "default") return { mode: "default" };
  const resolvedPath = resolveProfileDir(profile, context);
  return {
    mode: profile.mode,
    ...(profile.mode === "custom" && profile.path !== undefined ? { path: profile.path } : {}),
    ...(resolvedPath === null ? {} : { resolvedPath }),
    ...(canShareConfigOf(spec) && profile.shareConfig === true ? { shareConfig: true } : {}),
  };
}

function isWithin(target: string, root: string): boolean {
  const normalizedTarget = resolve(target);
  const normalizedRoot = resolve(root);
  return (
    normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}${sep}`)
  );
}

function syncOverlayEntries(
  profileDir: string,
  sourceDir: string,
  entries: ReadonlyArray<string>,
  shareConfig: boolean,
): void {
  const resolvedSource = resolve(sourceDir);
  for (const entry of entries) {
    const sourcePath = join(resolvedSource, entry);
    const targetPath = join(profileDir, entry);
    const existingLinkTarget = readSymlinkTarget(targetPath);

    if (!shareConfig) {
      // 关闭共享时只清掉我们指向默认目录的软链,绝不碰用户真实文件或别的软链
      if (existingLinkTarget !== null && isWithin(existingLinkTarget, resolvedSource)) {
        try {
          unlinkSync(targetPath);
        } catch {
          // 已删除
        }
      }
      continue;
    }

    if (!existsSync(sourcePath)) {
      if (existingLinkTarget !== null && isWithin(existingLinkTarget, resolvedSource)) {
        try {
          unlinkSync(targetPath);
        } catch {
          // 悬空软链清理失败不挡启动
        }
      }
      continue;
    }

    if (existingLinkTarget !== null) {
      if (existingLinkTarget === resolve(sourcePath)) continue;
      if (!isWithin(existingLinkTarget, resolvedSource)) continue;
      try {
        unlinkSync(targetPath);
      } catch {
        continue;
      }
    } else if (existsSync(targetPath)) {
      // 目标位置已有真实文件/目录(用户为这个账号单独建的):保留不动
      continue;
    }

    let isDir = false;
    try {
      isDir = statSync(sourcePath).isDirectory();
    } catch {
      continue;
    }
    try {
      symlinkSync(
        sourcePath,
        targetPath,
        process.platform === "win32" && isDir ? "junction" : isDir ? "dir" : "file",
      );
    } catch {
      // Windows 未开开发者模式时文件软链可能 EPERM:降级跳过,不阻断启动
    }
  }
}

// `KIRO_HOME` 也写上:服务端继承到的那个会让各账号共用会话
const homeEnvOf = (spec: HomeIsolationSpec, dir: string): AgentEnv => ({
  HOME: dir,
  KIRO_HOME: join(dir, ...spec.configDir),
});

/** `path` 在主目录里面时按段给出相对路径,否则 null。 */
function segmentsUnder(home: string, path: string): string[] | null {
  const rel = relative(resolve(home), resolve(path));
  return rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)
    ? null
    : rel.split(sep);
}

function materializeHome(
  spec: HomeIsolationSpec,
  dir: string,
  home: string,
  profilesDir: string,
  shareConfig: boolean,
): void {
  // 指到主目录本身或它的上级:就是默认账号,不能往里面铺软链
  if (isWithin(home, dir)) return;
  // zulv 的数据目录和这个账号目录自己也不链,免得软链绕成环
  const dataRoot = segmentsUnder(home, dirname(profilesDir)) ?? segmentsUnder(home, profilesDir);
  const own = segmentsUnder(home, dir);
  mirrorHome(
    home,
    dir,
    [spec.configDir, spec.dataDir, dataRoot, own].filter((path) => path !== null),
  );
  const dataDir = join(dir, ...spec.dataDir);
  mkdirSync(dataDir, { recursive: true });
  for (const entry of spec.sharedData) {
    const source = join(home, ...spec.dataDir, entry);
    if (existsSync(source)) linkIfAbsent(source, join(dataDir, entry));
  }
  const configDir = join(dir, ...spec.configDir);
  for (const entry of spec.sharedEntries)
    mkdirSync(dirname(join(configDir, entry)), { recursive: true });
  syncOverlayEntries(configDir, join(home, ...spec.configDir), spec.sharedEntries, shareConfig);
}

/**
 * 纯计算该 profile 对应的环境变量(不碰磁盘,供 `listAgents` / 缓存键等高频只读路径使用)。
 */
export function profileEnvOf(
  providerKey: string | null | undefined,
  profile: AgentProfile,
  context: ProfileContext,
): AgentEnv {
  const spec = isolationSpecOf(providerKey);
  if (spec === undefined || profile.mode === "default") return {};
  const dir = resolveProfileDir(profile, context);
  if (dir === null) return {};

  if (spec.kind === "dir") return { [spec.envVar]: dir };

  if (spec.kind === "home") return homeEnvOf(spec, dir);

  if (spec.kind === "xdg") {
    const dataDir = join(dir, "data");
    const stateDir = join(dir, "state");
    if (profile.shareConfig === true) {
      // 不覆盖 XDG_CONFIG_HOME:天然共享 `~/.config/opencode`,同时隔离 auth.json / opencode.db
      return { XDG_DATA_HOME: dataDir, XDG_STATE_HOME: stateDir };
    }
    return {
      XDG_DATA_HOME: dataDir,
      XDG_STATE_HOME: stateDir,
      XDG_CONFIG_HOME: join(dir, "config"),
    };
  }

  // copilot: 同时隔离 Copilot CLI (`COPILOT_HOME`) 与 gh CLI (`GH_CONFIG_DIR`,额度探测也用它)
  return {
    COPILOT_HOME: join(dir, "copilot"),
    GH_CONFIG_DIR: join(dir, "gh"),
  };
}

/**
 * 幂等确保隔离目录与白名单共享配置就绪,并返回启动该实例时应叠加的环境变量。
 * 调用开销极低(仅检查少量白名单顶层项),在新建/更新配置与真正启动进程前调用。
 */
export function materializeProfile(
  providerKey: string | null | undefined,
  profile: AgentProfile,
  context: ProfileContext,
): AgentEnv {
  const spec = isolationSpecOf(providerKey);
  if (spec === undefined || profile.mode === "default") return {};
  const dir = resolveProfileDir(profile, context);
  if (dir === null) return {};

  const home = context.home ?? homedir();
  mkdirSync(dir, { recursive: true });

  if (spec.kind === "dir") {
    const sourceDir = join(home, ...spec.defaultSubpath);
    // 只有源目录和目标目录不是同一个路径时才做软链同步
    if (resolve(sourceDir) !== resolve(dir)) {
      syncOverlayEntries(dir, sourceDir, spec.sharedEntries, profile.shareConfig === true);
    }
    return { [spec.envVar]: dir };
  }

  if (spec.kind === "home") {
    materializeHome(spec, dir, home, context.profilesDir, profile.shareConfig === true);
    return homeEnvOf(spec, dir);
  }

  if (spec.kind === "xdg") {
    const dataDir = join(dir, "data");
    const stateDir = join(dir, "state");
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(stateDir, { recursive: true });
    if (profile.shareConfig === true) {
      return { XDG_DATA_HOME: dataDir, XDG_STATE_HOME: stateDir };
    }
    const configDir = join(dir, "config");
    mkdirSync(configDir, { recursive: true });
    return { XDG_DATA_HOME: dataDir, XDG_STATE_HOME: stateDir, XDG_CONFIG_HOME: configDir };
  }

  const copilotDir = join(dir, "copilot");
  const ghDir = join(dir, "gh");
  mkdirSync(copilotDir, { recursive: true });
  mkdirSync(ghDir, { recursive: true });
  return { COPILOT_HOME: copilotDir, GH_CONFIG_DIR: ghDir };
}

/** 安全删除托管账号目录(绝不越出 `profilesDir`)。 */
export function removeManagedProfileDir(agentId: string, profilesDir: string): void {
  if (!SAFE_AGENT_ID.test(agentId)) return;
  const root = resolve(profilesDir);
  const target = resolve(root, agentId);
  if (target === root || !target.startsWith(`${root}${sep}`)) return;
  rmSync(target, { recursive: true, force: true });
}
