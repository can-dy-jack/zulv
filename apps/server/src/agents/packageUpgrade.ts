import type { AgentPackageMethod, AgentPackageRole } from "@zulv/contracts";
import { execFile, spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, posix, win32 } from "node:path";
import { launchSpec, resolveOnPath } from "@zulv/provider-core/server/launch";
import { killProcessGroup } from "@zulv/provider-core/server/processGroup";

/**
 * 一键升级用户自己装的 Provider 程序(参考 T3 Code 的 maintenanceResolver 和 cc-switch 的 tool_lifecycle):
 * 先从可执行文件的真实路径认出它是怎么装的,再用**同一种方式、写回同一个位置**升级,
 * 不另装一份到别处(否则 PATH 上命中的还是旧的)。认不出来的不猜,只给建议命令让用户自己跑。
 *
 * Claude Code 和 Codex 各两个包:ACP 适配器(`@agentclientprotocol/claude-agent-acp`、
 * `@agentclientprotocol/codex-acp`)和 CLI(`@anthropic-ai/claude-code` 的 `claude`、`@openai/codex` 的 `codex`),
 * 写在这里;其余 Provider 的写在 `providerPackages.ts`。
 *
 * 分工:npm 全局装的一律由我们用那个前缀自带的 npm 升级(工具自己的升级命令多半用 PATH 上第一个 npm,
 * 服务端的 PATH 和用户 shell 的不一样时会装到别的前缀);Homebrew 的用 brew;只有官方安装器装的
 * 才跑工具自己的升级命令(`claude update`、`omp update`……),因为只有它知道自己的目录布局。
 */

/** 查最新版本时手上有的:服务端的环境和这份安装的入口(有的要问工具自己 `update --check`)。 */
export interface LatestContext {
  readonly env: NodeJS.ProcessEnv;
  readonly command: string;
}

export interface NativeUpdate {
  /**
   * 官方安装器装出来的路径特征。`normalized` 是已统一成 `/`、小写的入口或真实路径(两个各问一次),
   * `real` 是原样的真实路径(要看旁边标记文件的用它)。Homebrew 和 node_modules 里的不会走到这里。
   */
  readonly isPath: (normalized: string, real: string) => boolean;
  /** 自升级的参数(`claude update`、`codex update`)。 */
  readonly args: ReadonlyArray<string>;
  /** 自升级时要带的环境变量,按这份安装的入口和真实路径算(Codex 要知道自己的 `CODEX_HOME` 和入口目录)。 */
  readonly env?: (real: string, command: string) => Readonly<Record<string, string>>;
  /** 从真实路径读出版本号(读不出是 null,再问 `--version`)。 */
  readonly versionOf?: (real: string) => string | null;
  /** 官方安装器那条线上的最新版本(和 npm 的 latest 不一定同步)。 */
  readonly latest: (context: LatestContext) => Promise<string>;
  /** 只有这些版本的自升级核对过(opencode 1.x 的会改 rc 文件、会卡住等确认);不写是都行。 */
  readonly supports?: (version: string | null) => boolean;
}

export interface UpgradePackageSpec {
  readonly id: AgentPackageRole;
  /** npm 包名;`npm: false` 的(只有官方安装器)是程序名,只用来显示和加锁。 */
  readonly package: string;
  /** 发不发 npm:`false` 时不认 npm / pnpm / bun 等装法(碰到就只给 `suggest`),也不问 npm 的最新版本。 */
  readonly npm?: boolean;
  /** 认哪些 Homebrew 名字(formula 或 cask);不写是都认。同名的别的工具(fx)写空数组。 */
  readonly brew?: ReadonlyArray<string>;
  /** zulv 不替你升级时建议的命令(工具自己的升级命令,在终端里跑能处理它认得的各种装法)。 */
  readonly suggest?: string;
  /** 不发 npm、又没有 `native` 的包查最新版本的办法(没有就不查)。 */
  readonly latest?: (context: LatestContext) => Promise<string>;
  /** `--version` 的输出怎么读成版本号(fx 的 dev 版带提交号);不写按通用规则。 */
  readonly parseVersion?: (raw: string) => string | null;
  /** 背后的产品名(界面写 "Claude Code CLI"、"内置 Codex 0.178.0")。 */
  readonly product: string;
  /** 怎么找到它:`launch` = agent 启动的那个命令;否则按名字在 PATH 上找,`env` 里写了路径时用那个。 */
  readonly locate: "launch" | { readonly bin: string; readonly env?: string };
  /** npm 全局安装时追加的参数。 */
  readonly npmArgs?: ReadonlyArray<string>;
  readonly native?: NativeUpdate;
}

export type InstallSource =
  | { readonly kind: "managed" }
  | { readonly kind: "native" }
  | { readonly kind: "npm"; readonly prefix: string }
  | {
      readonly kind: "homebrew";
      readonly cask: boolean;
      readonly name: string;
      readonly prefix: string;
    }
  | { readonly kind: "manual"; readonly suggestion?: string };

export const methodOf = (source: InstallSource): AgentPackageMethod => source.kind;

export interface UpgradePlan {
  readonly executable: string;
  readonly args: ReadonlyArray<string>;
  /** 叠在服务端环境上的变量。 */
  readonly env: Readonly<Record<string, string>>;
  /** 给人看的一行命令。 */
  readonly display: string;
  /** 同一个位置同一时刻只跑一个升级(npm 前缀、Homebrew、原生安装器各一把锁)。 */
  readonly lockKey: string;
}

const NATIVE_RELEASES = "https://downloads.claude.ai/claude-code-releases";
const RELEASE_TIMEOUT_MS = 6_000;
const NATIVE_VERSION = /^\d+\.\d+\.\d+$/;
const RELEASE_VERSION = /^v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const MAX_RELEASE_BYTES = 256 * 1024;

export type Fetcher = (url: string, init: { signal: AbortSignal }) => Promise<Response>;
const defaultFetch: Fetcher = (url, init) => fetch(url, init);

/** 官方版本地址上的版本号:`pick` 从返回的 JSON 里取(不给就是一行纯文本),前面的 `v` 去掉。 */
export async function fetchReleaseVersion(
  url: string,
  pick?: (body: unknown) => unknown,
  doFetch: Fetcher = defaultFetch,
): Promise<string> {
  const host = new URL(url).host;
  const response = await doFetch(url, { signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${host} answered ${response.status}.`);
  const text = await response.text();
  if (text.length > MAX_RELEASE_BYTES) throw new Error(`${host} returned too much.`);
  let raw: unknown = text.trim();
  if (pick !== undefined) {
    try {
      raw = pick(JSON.parse(text));
    } catch {
      throw new Error(`${host} returned something unreadable.`);
    }
  }
  const version = typeof raw === "string" ? RELEASE_VERSION.exec(raw.trim())?.[1] : undefined;
  if (version === undefined) throw new Error(`${host} returned no version.`);
  return version;
}

/** 取 JSON 里一条路径上的值(`["build", "version"]`)。 */
export const field =
  (...keys: ReadonlyArray<string>) =>
  (body: unknown): unknown =>
    keys.reduce<unknown>(
      (value, key) =>
        typeof value === "object" && value !== null
          ? (value as Record<string, unknown>)[key]
          : undefined,
      body,
    );

const CHECK_TIMEOUT_MS = 30_000;
/** 问工具自己(`grok update --check --json`):在临时目录里跑、不接 stdin,返回 stdout。 */
export function runCheck(
  command: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const launch = launchSpec(command, args, { env });
  return new Promise((resolve, reject) => {
    execFile(
      launch.command,
      [...launch.args],
      {
        ...(launch.shell === true ? { shell: true } : {}),
        cwd: tmpdir(),
        env,
        timeout: CHECK_TIMEOUT_MS,
        maxBuffer: MAX_RELEASE_BYTES,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error === null) return resolve(stdout);
        const detail = outputTail(stderr || stdout);
        reject(
          new Error(
            `${basename(command)} ${args.join(" ")} failed${detail === "" ? "" : `: ${detail}`}`,
          ),
        );
      },
    );
  });
}

const readJson = (file: string): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
};

/**
 * Claude Code 自动更新走哪条线(`autoUpdatesChannel`:latest / stable):用户设置在前,
 * 管理员下发的 managed-settings 在后、后面的盖前面的(和 Claude Code 自己的优先级一致)。
 */
export function claudeUpdateChannel(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): "latest" | "stable" {
  const configDir = env.CLAUDE_CONFIG_DIR?.trim() || join(env.HOME ?? homedir(), ".claude");
  const managedDir =
    platform === "darwin"
      ? "/Library/Application Support/ClaudeCode"
      : platform === "win32"
        ? join(env.PROGRAMFILES ?? "C:\\Program Files", "ClaudeCode")
        : "/etc/claude-code";
  let channel: "latest" | "stable" = "latest";
  for (const file of [
    join(configDir, "settings.json"),
    join(managedDir, "managed-settings.json"),
  ]) {
    const value = readJson(file)?.autoUpdatesChannel;
    if (value === "latest" || value === "stable") channel = value;
  }
  return channel;
}

/** 原生安装器那条线的最新版本:`downloads.claude.ai/claude-code-releases/<latest|stable>` 是一行纯文本版本号。 */
export async function claudeNativeLatest(
  env: NodeJS.ProcessEnv = process.env,
  doFetch: (url: string, init: { signal: AbortSignal }) => Promise<Response> = (url, init) =>
    fetch(url, init),
): Promise<string> {
  const url = `${NATIVE_RELEASES}/${claudeUpdateChannel(env)}`;
  const response = await doFetch(url, { signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Claude Code releases answered ${response.status}.`);
  const text = (await response.text()).trim();
  if (!NATIVE_VERSION.test(text)) throw new Error("Claude Code releases returned no version.");
  return text;
}

/**
 * Claude Code 原生安装:`~/.local/bin/claude` 链到 `${XDG_DATA_HOME:-~/.local/share}/claude/versions/<版本>`,
 * Windows 上是 `~/.local/bin/claude.exe`。
 */
const isClaudeNativePath = (normalized: string): boolean =>
  normalized.endsWith("/.local/bin/claude.exe") ||
  normalized.includes("/.local/share/claude/") ||
  normalized.includes("/claude/versions/");

/** 已核对过一键升级的 Claude Code 两个包。 */
export const CLAUDE_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "acp",
    package: "@agentclientprotocol/claude-agent-acp",
    product: "Claude Code",
    locate: "launch",
    // 平台二进制(claude-agent-sdk-<平台>)是可选依赖,用户的 npmrc 里关掉可选依赖会装出跑不起来的适配器
    npmArgs: ["--include=optional"],
  },
  {
    id: "cli",
    package: "@anthropic-ai/claude-code",
    product: "Claude Code",
    locate: { bin: "claude", env: "CLAUDE_CODE_EXECUTABLE" },
    // npm 包靠 postinstall 装平台二进制:npm 12 默认拦截安装脚本,抵消用户 npmrc 里的相反设置(npm 10/11 上无副作用)
    npmArgs: [
      "--ignore-scripts=false",
      "--include=optional",
      "--allow-scripts=@anthropic-ai/claude-code",
    ],
    native: {
      isPath: isClaudeNativePath,
      args: ["update"],
      latest: ({ env }) => claudeNativeLatest(env),
    },
  },
];

/**
 * Codex 官方独立安装器(`chatgpt.com/codex/install.sh` / `install.ps1`)的布局:发布包在
 * `<CODEX_HOME>/packages/standalone/releases/<版本>-<平台>/`,PATH 上的入口(`~/.local/bin/codex`,
 * Windows 是 `%LOCALAPPDATA%\Programs\OpenAI\Codex\bin` 的 junction)解开后都落在这里。
 */
const CODEX_STANDALONE = "/packages/standalone/";
/** 这份独立安装的 `CODEX_HOME`(原样大小写);不是独立安装是 null。 */
export function codexStandaloneHome(real: string): string | null {
  // 只把 `\` 换成 `/`,长度不变,下标可以直接用在原串上
  const index = real.replaceAll("\\", "/").toLowerCase().indexOf(CODEX_STANDALONE);
  if (index <= 0) return null;
  return real.slice(0, index);
}
const CODEX_RELEASE_DIR =
  /\/packages\/standalone\/releases\/(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[.\d]*)?)-[^/]+\//i;
const CODEX_CHANNEL = "https://releases.openai.com/codex/channels/latest";
/**
 * `codex update` 装的是官方发布渠道上的版本,可能比 npm 的 latest 慢:问渠道本身
 * (`tag_name` 是 `rust-v0.180.0`)。
 */
export async function codexNativeLatest(
  _env: NodeJS.ProcessEnv = process.env,
  doFetch: (url: string, init: { signal: AbortSignal }) => Promise<Response> = (url, init) =>
    fetch(url, init),
): Promise<string> {
  const response = await doFetch(CODEX_CHANNEL, {
    signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Codex releases answered ${response.status}.`);
  const tag = ((await response.json()) as { tag_name?: unknown }).tag_name;
  const version = typeof tag === "string" ? /^rust-v(\d+\.\d+\.\d+)$/.exec(tag)?.[1] : undefined;
  if (version === undefined) throw new Error("Codex releases returned no version.");
  return version;
}

/** 已核对过一键升级的 Codex 两个包。 */
export const CODEX_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "acp",
    package: "@agentclientprotocol/codex-acp",
    product: "Codex",
    locate: "launch",
    // 平台二进制(@openai/codex-<平台>)是可选依赖
    npmArgs: ["--include=optional"],
  },
  {
    id: "cli",
    package: "@openai/codex",
    product: "Codex",
    locate: { bin: "codex", env: "CODEX_PATH" },
    // 平台二进制同样是可选依赖;@openai/codex 没有安装脚本
    npmArgs: ["--include=optional"],
    native: {
      isPath: (normalized) => normalized.includes(CODEX_STANDALONE),
      args: ["update"],
      // `codex update` 是重跑官方安装脚本,它只认环境变量(2026-12 用 0.178.0 → 0.180.0 在隔离目录实测):
      // - CODEX_HOME:找到自己装在哪儿;服务端进程不一定继承用户 shell 里设的那个,按真实路径算出来显式给;
      // - CODEX_INSTALL_DIR:入口放哪儿。不给就放 `~/.local/bin`,入口原本在别处时会多出一个入口、
      //   还往 `~/.zprofile` 里加一段 PATH;
      // - CODEX_NON_INTERACTIVE:不停下来问。
      env: (real, command) => {
        const home = codexStandaloneHome(real);
        return {
          CODEX_NON_INTERACTIVE: "1",
          ...(home === null ? {} : { CODEX_HOME: home }),
          CODEX_INSTALL_DIR: dirname(command),
        };
      },
      versionOf: (real) => CODEX_RELEASE_DIR.exec(real.replaceAll("\\", "/"))?.[1] ?? null,
      latest: ({ env }) => codexNativeLatest(env),
    },
  },
];

export const normalizePath = (path: string): string => path.replaceAll("\\", "/").toLowerCase();

/** `<前缀>/lib/node_modules/<包>/…`(POSIX 的 npm 全局布局)里的前缀;前缀里再有 node_modules 的(项目依赖)不算。 */
export function npmGlobalPrefix(realPath: string, packageName: string): string | null {
  const slash = realPath.replaceAll("\\", "/");
  const lower = slash.toLowerCase();
  const segment = `/lib/node_modules/${packageName.toLowerCase()}/`;
  const index = lower.lastIndexOf(segment);
  if (index < 0 || lower.slice(0, index).includes("/node_modules/")) return null;
  // volta 的包目录长得和 npm 全局一样,但要用 `volta install` 升级
  if (lower.slice(0, index).includes("/.volta/")) return null;
  // Homebrew 的 formula 自己带的 node_modules(`Cellar/pi-coding-agent/<版本>/libexec/lib/node_modules/…`)
  // 归 brew:往这个 keg 里装等于改了 brew 的东西;Homebrew 的 Node 装的全局包在 `<brew 前缀>/lib`,不受影响
  if (/\/(?:cellar|caskroom)\//.test(lower.slice(0, index))) return null;
  // mise 的工具目录也像,只有它自己的 Node 下面的才归 npm
  const miseTool = /\/mise\/installs\/([^/]+)\/[^/]+$/.exec(lower.slice(0, index))?.[1];
  if (miseTool !== undefined && miseTool !== "node") return null;
  return index === 0 ? "/" : slash.slice(0, index);
}

const HOMEBREW_KEG = /^(.*)\/(cellar|caskroom)\/([^/]+)\/[^/]+\//i;

export function homebrewOwner(
  realPath: string,
): { readonly cask: boolean; readonly name: string; readonly prefix: string } | null {
  const match = HOMEBREW_KEG.exec(realPath.replaceAll("\\", "/"));
  if (match === null) return null;
  return { cask: match[2]!.toLowerCase() === "caskroom", name: match[3]!, prefix: match[1]! };
}

/**
 * 认出一份安装是怎么装的。`command` 是 PATH 上命中的入口,`real` 是解开符号链接后的真实文件。
 * 顺序有讲究:npm 前缀先于 Homebrew(Homebrew 的 Node 装的全局包归 npm);Homebrew 先于原生安装器
 * (cask 里的二进制也能自升级,但那会让 brew 的记录对不上;同名的别的工具也在这里挡掉);原生安装器的路径
 * 要确认不在 node_modules 里(npm 装的 claude 也可能被链到 `~/.local/bin`)。
 */
export function detectInstallSource(input: {
  readonly spec: UpgradePackageSpec;
  readonly command: string;
  readonly real: string;
  readonly managed: boolean;
  readonly platform?: NodeJS.Platform;
  /** Windows 上 npm 的 `.cmd` 入口不是链接,要看它旁边有没有那个包(测试注入)。 */
  readonly exists?: (path: string) => boolean;
}): InstallSource {
  const { spec, command, real, managed } = input;
  const platform = input.platform ?? process.platform;
  const exists = input.exists ?? existsSync;
  if (managed) return { kind: "managed" };
  const paths = [normalizePath(command), normalizePath(real)];
  const pkg = spec.package;
  const latest = `${pkg}@latest`;
  const onNpm = spec.npm !== false;
  const manual: InstallSource =
    spec.suggest === undefined ? { kind: "manual" } : { kind: "manual", suggestion: spec.suggest };
  if (paths.some((path) => path.startsWith("/nix/store/") || path.includes("/.nix-profile/")))
    return { kind: "manual" };
  // Vite+ 自己管全局包(`vp i -g`):入口在它的 bin 里,不能绕开它用 npm 装,否则它的记录和链接对不上
  if (isVitePlusPath(normalizePath(command)))
    return onNpm ? { kind: "manual", suggestion: `vp i -g ${latest}` } : manual;
  if (onNpm) {
    const prefix = npmGlobalPrefix(real, pkg);
    if (prefix !== null) return { kind: "npm", prefix };
    // Windows:`<前缀>\claude-agent-acp.cmd` 旁边是 `<前缀>\node_modules\<包>`
    if (platform === "win32") {
      const dir = win32.dirname(command);
      if (exists(win32.join(dir, "node_modules", ...pkg.split("/"), "package.json")))
        return { kind: "npm", prefix: dir };
    }
  }
  const inNodeModules = paths.some((path) => path.includes("/node_modules/"));
  const brew = homebrewOwner(real);
  // 认名字的(写了 `brew`)连 formula 自带的 node_modules 一起算 brew 的(pi 的 formula 就是一份 npm 包)
  if (brew !== null && (!inNodeModules || spec.brew !== undefined)) {
    // 不认的名字(同名的别的工具,或者没核对过的 tap)不替你升级,也不跑工具自己的升级命令
    if (spec.brew !== undefined && !spec.brew.includes(brew.name.toLowerCase()))
      return { kind: "manual" };
    return { kind: "homebrew", ...brew };
  }
  // 别的包管理器的目录:不当成官方安装器,有建议命令就给(不发 npm 的给工具自己的升级命令)
  const managerSuggestion = paths.some((path) => path.includes("/.volta/"))
    ? `volta install ${pkg}`
    : paths.some((path) => path.includes("/.bun/"))
      ? `bun add -g ${latest}`
      : paths.some((path) => path.includes("/pnpm/"))
        ? `pnpm add -g ${latest}`
        : paths.some((path) => /\/yarn\/(?:data\/)?global\//.test(path))
          ? `yarn global add ${latest}`
          : null;
  if (managerSuggestion !== null)
    return onNpm ? { kind: "manual", suggestion: managerSuggestion } : manual;
  if (
    spec.native !== undefined &&
    !inNodeModules &&
    paths.some((path) => spec.native!.isPath(path, real))
  )
    return { kind: "native" };
  return manual;
}

/** Vite+ 的 bin 目录:默认 `~/.vite-plus`,XDG 布局 `~/.local/share/vite-plus`,Windows `%LOCALAPPDATA%\\vite-plus`。 */
export const isVitePlusPath = (normalized: string): boolean =>
  /\/(?:\.vite-plus|\.local\/share\/vite-plus|appdata\/local\/vite-plus)\//.test(normalized);

/**
 * 前缀里没有自带 npm 时 PATH 上的那个;是 Vite+ 的垫片(链到 `vp`)就不用:它会把 `-g` 装的包
 * 另外链进自己的 bin(实测),等于多装了一个入口。
 */
function npmOnPath(env: NodeJS.ProcessEnv): string | null {
  const found = resolveOnPath("npm", env);
  if (found === null) return null;
  const real = realPathOf(found);
  return isVitePlusPath(normalizePath(found)) || /^vp(?:\.exe)?$/i.test(basename(real))
    ? null
    : found;
}

const SAFE_WORD = /^[\w./:@=+-]+$/;
const quote = (word: string): string =>
  SAFE_WORD.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
const display = (executable: string, args: ReadonlyArray<string>): string =>
  [executable, ...args].map(quote).join(" ");

/** 怎么升级(纯计算;`exists` 用来找前缀里自带的 npm、Homebrew 的 brew)。manual 和 managed 不在这里升级,返回 null。 */
export function planUpgrade(input: {
  readonly spec: UpgradePackageSpec;
  readonly source: InstallSource;
  readonly command: string;
  /** 解开符号链接后的真实文件(原生安装算环境变量用);不给就当和 `command` 一样。 */
  readonly real?: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly exists?: (path: string) => boolean;
  /** 前缀里没有 npm 时用哪个(测试注入;默认 PATH 上的,Vite+ 垫片不算)。 */
  readonly fallbackNpm?: () => string | null;
}): UpgradePlan | null {
  const { spec, source, command, env } = input;
  const platform = input.platform ?? process.platform;
  const exists = input.exists ?? existsSync;
  const fallbackNpm = input.fallbackNpm ?? (() => npmOnPath(env));
  const path = env.PATH ?? env.Path ?? "";
  switch (source.kind) {
    case "native": {
      if (spec.native === undefined) return null;
      const nativeEnv = spec.native.env?.(input.real ?? command, command) ?? {};
      const prefix = Object.entries(nativeEnv).map(([key, value]) => `${key}=${quote(value)}`);
      // 入口目录放 PATH 最前:有的工具按 PATH 找"自己"再升级(omp 用 `which omp`,实测会升级 PATH 上
      // 排在前面的另一份),这样找到的就是这一份
      const paths = platform === "win32" ? win32 : posix;
      const bin = paths.dirname(command);
      return {
        executable: command,
        args: spec.native.args,
        env: { ...nativeEnv, PATH: path === "" ? bin : `${bin}${paths.delimiter}${path}` },
        display: [...prefix, display(command, spec.native.args)].join(" "),
        lockKey: `native:${spec.package}`,
      };
    }
    case "npm": {
      // 用这个前缀自带的 npm(nvm 的每个 Node 各有一份),并把它的 bin 放在 PATH 最前,
      // 这样 `#!/usr/bin/env node` 找到的也是同一个 Node;没有自带的再用 PATH 上的 npm,靠 --prefix 写回原处
      const paths = platform === "win32" ? win32 : posix;
      const bin = platform === "win32" ? source.prefix : paths.join(source.prefix, "bin");
      const sibling = paths.join(bin, platform === "win32" ? "npm.cmd" : "npm");
      const npm = exists(sibling) ? sibling : fallbackNpm();
      if (npm === null) return null;
      const args = [
        "install",
        "-g",
        "--prefix",
        source.prefix,
        "--no-fund",
        "--no-audit",
        ...(spec.npmArgs ?? []),
        `${spec.package}@latest`,
      ];
      return {
        executable: npm,
        args,
        env: { PATH: path === "" ? bin : `${bin}${paths.delimiter}${path}` },
        display: display(npm, args),
        lockKey: `npm:${normalizePath(source.prefix)}`,
      };
    }
    case "homebrew": {
      const brew = join(source.prefix, "bin", "brew");
      if (!exists(brew)) return null;
      const args = ["upgrade", ...(source.cask ? ["--cask"] : []), source.name];
      return {
        executable: brew,
        args,
        // 不顺带升级别的东西、不跑清理,只动这一个
        env: { HOMEBREW_NO_INSTALL_CLEANUP: "1", HOMEBREW_NO_ENV_HINTS: "1" },
        display: display(brew, args),
        lockKey: "homebrew",
      };
    }
    case "managed":
    case "manual":
      return null;
  }
}

/** 给 `manual` 的建议命令:认得出用了什么工具就用它,否则没有。 */
export const suggestionOf = (source: InstallSource): string | undefined =>
  source.kind === "manual" ? source.suggestion : undefined;

/** 解开符号链接;读不了就原样。 */
export function realPathOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** Homebrew 上的最新版本:`brew info --json=v2`(不联网更新 tap,读本地索引)。 */
export function homebrewLatest(
  source: Extract<InstallSource, { kind: "homebrew" }>,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const brew = join(source.prefix, "bin", "brew");
  return new Promise((resolve, reject) => {
    execFile(
      brew,
      ["info", "--json=v2", source.cask ? "--cask" : "--formula", source.name],
      {
        env: { ...env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ENV_HINTS: "1" },
        timeout: 30_000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout) => {
        if (error !== null) return reject(new Error(`brew info failed: ${error.message}`));
        try {
          const parsed = JSON.parse(stdout) as {
            casks?: ReadonlyArray<{ version?: unknown }>;
            formulae?: ReadonlyArray<{ versions?: { stable?: unknown } }>;
          };
          const version = source.cask
            ? parsed.casks?.[0]?.version
            : parsed.formulae?.[0]?.versions?.stable;
          if (typeof version !== "string" || version === "")
            return reject(new Error(`Homebrew has no version for ${source.name}.`));
          // cask 的版本可能带构建号(`2.1.358,abc`)
          resolve(version.split(",")[0]!);
        } catch {
          reject(new Error("brew info returned something unreadable."));
        }
      },
    );
  });
}

/**
 * 已装的版本:优先读包自己的 package.json(名字要对得上),原生安装看版本目录名,
 * 都不行再问 `<命令> --version`(交给调用方,这里只读文件)。
 */
export function installedVersionFromFiles(spec: UpgradePackageSpec, real: string): string | null {
  let dir = dirname(real);
  for (;;) {
    const manifest = readJson(join(dir, "package.json"));
    if (manifest !== null) {
      if (manifest.name === spec.package && typeof manifest.version === "string")
        return manifest.version;
      break;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const fromPath = spec.native?.versionOf?.(real);
  if (fromPath !== undefined && fromPath !== null) return fromPath;
  const name = basename(real);
  return NATIVE_VERSION.test(name) ? name : null;
}

/**
 * 几百 MB 的二进制(omp、grok、Antigravity 的官方安装器,devin 的 npm 平台包)实测慢网下要十几到二十几分钟。
 * 宁可等久一点:npm 在中途被杀会留下半装的包(旧的已挪走、入口已删,实测),重跑一次才能恢复。
 */
const UPGRADE_TIMEOUT_MS = 30 * 60_000;
const OUTPUT_TAIL_CHARS = 4000;
const MESSAGE_CHARS = 500;

// 进度条和终端控制符(没有 TTY 时 kiro、fx、devin 照样输出 `\r`、`ESC[K`、`ESC[?2004l`)
// oxlint-disable-next-line no-control-regex
const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

/** 输出的最后几行,一行写完(给错误信息用)。原地重画的进度只留最后一帧。 */
export const outputTail = (text: string): string => {
  const lines = text
    // 回到行首、清行(opencode 的转圈)和 `\r` 一样是在原地重画
    // oxlint-disable-next-line no-control-regex
    .replace(/\u001b\[[0-9;]*[GK]/g, "\r")
    .replace(ANSI, "")
    .split("\n")
    .map((line) => (line.split("\r").findLast((part) => part.trim() !== "") ?? "").trim())
    .filter(Boolean);
  const last = lines.slice(-4).join(" | ");
  return last.length > MESSAGE_CHARS ? `${last.slice(0, MESSAGE_CHARS)}…` : last;
};

/**
 * 跑一次升级:参数按数组传、不经过 shell(Windows 的 `.cmd` 例外,见 `launchSpec`),在临时目录里跑免得读到项目的 .npmrc。
 * 成功时返回输出的最后几行:很多工具"什么也没做"(已是最新、另一个升级在跑)也是退出码 0,调用方要靠版本判断、拿它解释。
 */
export function runUpgradePlan(plan: UpgradePlan, env: NodeJS.ProcessEnv): Promise<string> {
  const spawnEnv = {
    ...env,
    ...plan.env,
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
  };
  const launch = launchSpec(plan.executable, plan.args, { env: spawnEnv });
  return new Promise((resolve, reject) => {
    let output = "";
    let timedOut = false;
    const child = spawn(launch.command, [...launch.args], {
      ...(launch.shell === true ? { shell: true } : {}),
      cwd: tmpdir(),
      env: spawnEnv,
      stdio: ["ignore", "pipe", "pipe"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    const keep = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_CHARS);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, UPGRADE_TIMEOUT_MS);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`Could not run ${basename(plan.executable)}: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut)
        return reject(
          new Error(
            "The upgrade took more than 30 minutes and was stopped. This copy may be half-installed; run the upgrade again.",
          ),
        );
      if (code === 0) return resolve(outputTail(output));
      const detail = outputTail(output);
      reject(
        new Error(
          `${basename(plan.executable)} exited with ${code}${detail === "" ? "" : `: ${detail}`}`,
        ),
      );
    });
  });
}
