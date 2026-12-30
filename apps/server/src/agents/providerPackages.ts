import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  field,
  fetchReleaseVersion,
  normalizePath,
  runCheck,
  type Fetcher,
  type LatestContext,
  type UpgradePackageSpec,
} from "./packageUpgrade.ts";

/**
 * Claude Code、Codex 以外内置 Provider 的一键升级(见 `packageUpgrade.ts` 的分工)。
 * 每个官方安装器都在隔离的 HOME 里真装过旧版、跑过一次自升级(2026-12,macOS arm64),
 * 记录了参数、非交互下的表现、多出的入口和 rc 文件改动;结论写在各条注释里。
 * 这些工具的升级命令在"已是最新"、"另一个升级在跑"时也是退出码 0,所以跑完一律以版本是否前进为准。
 */

const fileName = (normalized: string): string => normalized.slice(normalized.lastIndexOf("/") + 1);
/** 入口或真实路径的文件名是这几个之一(Windows 带 `.exe`)。 */
const named =
  (...names: ReadonlyArray<string>) =>
  (normalized: string): boolean =>
    names.some((name) => {
      const file = fileName(normalized);
      return file === name || file === `${name}.exe`;
    });

const readText = (file: string): string | null => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

const platformKey = (): string => `${process.platform}-${process.arch}`;
const unsupportedPlatform = (product: string): Error =>
  new Error(`${product} publishes no release for ${platformKey()}.`);

// ---------- pi ----------

/**
 * pi 官方安装器(`pi.dev/install.sh`):`~/.local/bin/pi` 链到 `<agentDir>/bin/pi`(一个 sh 启动脚本),
 * 版本在 `<agentDir>/install/releases/<版本>/`,当前版本写在 `install/current-version`,
 * 同一目录的 `managed-install.json` 是安装器自己认的标记(`kind: "pi-managed-install"`)。
 * 不靠目录名认:`~/.local/bin` 不在 PATH 上时安装器把链接放到 `/opt/homebrew/bin`。
 */
const piInstallDir = (real: string): string => join(dirname(dirname(real)), "install");
const isPiManaged = (normalized: string, real: string): boolean => {
  if (!named("pi")(normalized)) return false;
  const marker = readText(join(piInstallDir(real), "managed-install.json"));
  if (marker === null) return false;
  try {
    return (JSON.parse(marker) as { kind?: unknown }).kind === "pi-managed-install";
  } catch {
    return false;
  }
};

export const piLatest = (_: LatestContext, doFetch?: Fetcher): Promise<string> =>
  fetchReleaseVersion("https://pi.dev/api/latest-version", field("version"), doFetch);

export const PI_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "@earendil-works/pi-coding-agent",
    product: "pi",
    locate: "launch",
    // 和设置里给的安装命令一致;pi 自己升级 npm 安装时也带它
    npmArgs: ["--ignore-scripts"],
    brew: ["pi-coding-agent"],
    suggest: "pi update",
    native: {
      isPath: isPiManaged,
      // 必须经过启动脚本(入口):托管安装靠它设的 PI_MANAGED_INSTALL_ROOT 认,直接跑 releases 里的 pi
      // 会报 "pi cannot self-update this installation"。它在 install/staging 里 `npm ci` 新版本再切
      // current-version,不碰 rc 文件、不多入口;npm 用 PATH 上的(要 Node ≥ 22.19)
      args: ["update", "--self"],
      versionOf: (real) => readText(join(piInstallDir(real), "current-version"))?.trim() || null,
      // 安装器和 `pi update` 都问 pi.dev,不是 npm
      latest: (context) => piLatest(context),
    },
  },
];

// ---------- omp ----------

const OMP_TARGETS: Readonly<Record<string, string>> = {
  "darwin-arm64": "macos-arm64",
  "darwin-x64": "macos-x86_64",
  "linux-x64": "linux-x86_64",
  "linux-arm64": "linux-arm64",
};
/** omp 独立二进制那条线的最新版本(它自己的升级也问这里)。 */
export function ompLatest(_: LatestContext, doFetch?: Fetcher): Promise<string> {
  const target = OMP_TARGETS[platformKey()];
  if (target === undefined) return Promise.reject(unsupportedPlatform("omp"));
  return fetchReleaseVersion(
    `https://build.stencil.so/api/products/omp/latest/${target}?channel=stable`,
    field("build", "version"),
    doFetch,
  );
}

export const OMP_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "omp",
    product: "omp",
    locate: "launch",
    // npm / bun 装的 omp 要连着几个原生模块包一起装,升级时还可能换成独立二进制:交给它自己
    npm: false,
    brew: ["omp"],
    suggest: "omp update",
    native: {
      // 官方安装器(`omp.sh/install`)放一个独立二进制 `~/.local/bin/omp`(或 `PI_INSTALL_DIR`),
      // 没有版本目录。Tern 管的那份(`…/Application Support/Tern/omp/…`)它自己不升级,只说"去 Tern 里更新"
      isPath: (normalized) => named("omp")(normalized) && !normalized.includes("/tern/"),
      // 原地换文件(旧的留成 `omp.<时间>.bak`),不碰 rc 文件。注意它升级的是 PATH 上第一个 omp,
      // 不是被执行的那个——planUpgrade 把入口目录放在 PATH 最前,实测这样才升级到对的那份
      args: ["update"],
      latest: (context) => ompLatest(context),
    },
  },
];

// ---------- opencode ----------

const opencodeMajor = (version: string | null): number =>
  Number(/^(\d+)\./.exec(version ?? "")?.[1] ?? 0);

export const opencodeLatest = (_: LatestContext, doFetch?: Fetcher): Promise<string> =>
  fetchReleaseVersion("https://opencode.ai/update/api/latest/cli/npm", field("version"), doFetch);

export const OPENCODE_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    // 2.x 发在 @opencode/cli;1.x 的 opencode-ai 换包要卸载重装(`opencode upgrade --major`),交给用户
    package: "@opencode/cli",
    product: "opencode",
    locate: "launch",
    // 平台二进制是可选依赖,包自己有安装脚本(opencode 自己升级 npm 安装时也这么带)
    npmArgs: ["--ignore-scripts=false", "--include=optional", "--allow-scripts=@opencode/cli"],
    brew: ["opencode", "opencode-v2", "opencode-beta"],
    suggest: "opencode upgrade",
    native: {
      // curl 安装器写死 `$HOME/.opencode/bin/opencode`,opencode 自己也只按这个认;别处的二进制
      // `opencode upgrade` 会报认不出,带 `--method curl` 又会另装一份到 `~/.opencode/bin`,所以不带
      isPath: (normalized) => /\/\.opencode\/bin\/opencode(?:\.exe)?$/.test(normalized),
      // 重跑官方安装脚本,带 `--no-modify-path`,原地替换、不改 rc 文件
      args: ["upgrade"],
      latest: (context) => opencodeLatest(context),
      // 1.x 的 curl 升级跑旧安装脚本、会往 ~/.zshrc 加 PATH,认不出安装方式时还会卡在确认上
      supports: (version) => opencodeMajor(version) >= 2,
    },
  },
];

// ---------- Grok Build ----------

const GROK_DOWNLOAD =
  /\/downloads\/(?:agent-host|grok)-(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[.\d]*)?)-/i;

/** `grok update --check --json` 的 `latestVersion`:它知道自己是哪条线(unified 2.x / stock 1.x)、哪个渠道。 */
export async function grokLatest(
  { command, env }: LatestContext,
  check: typeof runCheck = runCheck,
): Promise<string> {
  const stdout = await check(command, ["update", "--check", "--json"], env);
  let latest: unknown;
  try {
    latest = (JSON.parse(stdout.trim()) as { latestVersion?: unknown }).latestVersion;
  } catch {
    throw new Error("grok update --check returned something unreadable.");
  }
  if (typeof latest !== "string" || latest.trim() === "")
    throw new Error("grok update --check returned no version.");
  return latest.trim();
}

export const GROK_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "@xai-official/grok",
    product: "Grok Build",
    locate: "launch",
    // 启动脚本去找平台二进制子包(可选依赖),不跑安装脚本也能用
    npmArgs: ["--include=optional"],
    brew: ["grok-build"],
    suggest: "grok update",
    native: {
      // 官方安装器的真实文件都在 `$GROK_HOME/downloads/` 下:unified 线 `agent-host-<版本>-<平台>`,
      // stock 线 `grok-<平台>`(升级过一次后是 `grok-<版本>-<平台>`)
      isPath: (normalized) => /\/downloads\/(?:agent-host|grok)-[^/]+$/.test(normalized),
      // 换 `~/.grok/bin` 里的链接指向新下载的文件(旧文件留着),入口不变,不碰 rc 文件;
      // 正在跑的会话不受影响,重开才用新版
      args: ["update"],
      versionOf: (real) => GROK_DOWNLOAD.exec(normalizePath(real))?.[1] ?? null,
      latest: (context) => grokLatest(context),
    },
  },
];

// ---------- Antigravity ----------

const AGY_OS: Readonly<Record<string, string>> = { darwin: "darwin", linux: "linux" };
const AGY_ARCH: Readonly<Record<string, string>> = { arm64: "arm64", x64: "amd64" };
/** Antigravity CLI 自动更新用的清单(ACP Registry 和 releases.json 都比它慢)。 */
export function antigravityLatest(_: LatestContext, doFetch?: Fetcher): Promise<string> {
  const os = AGY_OS[process.platform];
  const arch = AGY_ARCH[process.arch];
  if (os === undefined || arch === undefined)
    return Promise.reject(unsupportedPlatform("Antigravity"));
  return fetchReleaseVersion(
    `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${os}_${arch}.json`,
    field("version"),
    doFetch,
  );
}

export const ANTIGRAVITY_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "antigravity",
    product: "Antigravity",
    locate: "launch",
    // npm 上的 antigravity-cli 是占位包
    npm: false,
    brew: ["antigravity-cli"],
    suggest: "agy update",
    native: {
      // 官方安装器(`antigravity.google/cli/install.sh`)把 release 里的 `antigravity` 复制成 `~/.local/bin/agy`
      // (或 `--dir`),一个普通文件;zulv 自己装的那份在前面就认成 managed 了
      isPath: named("agy", "antigravity"),
      // 不问确认,原地替换(链接会被换成普通文件,旧的留成 `<名字>.<时间>.old`),不碰 rc 文件
      args: ["update"],
      latest: (context) => antigravityLatest(context),
    },
  },
];

// ---------- Kiro ----------

export const kiroLatest = (_: LatestContext, doFetch?: Fetcher): Promise<string> =>
  fetchReleaseVersion(
    "https://prod.download.cli.kiro.dev/stable/latest/manifest.json",
    field("version"),
    doFetch,
  );

export const KIRO_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "kiro-cli",
    product: "Kiro",
    locate: "launch",
    // npm 上的 kiro-cli 是别人的占位包
    npm: false,
    brew: ["kiro-cli"],
    suggest: "kiro-cli update",
    native: {
      // 官方安装器(`cli.kiro.dev/install`)放一个普通文件 `~/.local/bin/kiro-cli`
      isPath: named("kiro-cli"),
      // 非交互不问确认(会问的是安装器,所以别重跑安装器);新文件写到正在跑的那个的真实路径上,
      // 不碰 rc 文件;下载先放 $TMPDIR/kiro-cli-updates-<uid>/
      args: ["update"],
      latest: (context) => kiroLatest(context),
    },
  },
];

// ---------- fx ----------

export const fxLatest = (_: LatestContext, doFetch?: Fetcher): Promise<string> =>
  fetchReleaseVersion("https://releases.fx.sh/latest.txt", undefined, doFetch);

export const FX_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "fx",
    product: "fx",
    locate: "launch",
    // npm 和 Homebrew 上叫 fx 的是另一个工具(JSON 查看器),都不认
    npm: false,
    brew: [],
    suggest: "fx upgrade",
    // dev 渠道的版本是 `0.0.21-4a9d0f8 (dev)`:只比版本号
    parseVersion: (raw) => /^v?(\d+\.\d+\.\d+)/.exec(raw.trim())?.[1] ?? null,
    native: {
      // 官方安装器(`fx.sh/setup.sh`)放一个普通文件 `~/.local/bin/fx`(或 `FX_INSTALL_DIR`)
      isPath: named("fx"),
      // 不带 `--channel`:那是"选定并记住",会改写用户的设置。`--json` 一行结果,不出进度控制符
      args: ["upgrade", "--json"],
      latest: (context) => fxLatest(context),
    },
  },
];

// ---------- Devin ----------

const DEVIN_VERSION_DIR = /\/devin\/cli\/_versions\/(\d+\.\d+\.\d+)\/bin\/devin(?:\.exe)?$/i;

export const devinLatest = (_: LatestContext, doFetch?: Fetcher): Promise<string> =>
  fetchReleaseVersion(
    "https://static.devin.ai/cli/current/manifest.json",
    field("version"),
    doFetch,
  );

export const DEVIN_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "devin",
    product: "Devin",
    locate: "launch",
    // 平台二进制是可选依赖(`devin-<平台>`);npm 装的 devin 自己不升级,只叫你跑 npm
    npmArgs: ["--include=optional"],
    brew: ["devin"],
    suggest: "devin update",
    native: {
      // 官方安装器:`~/.local/bin/devin` → `${XDG_DATA_HOME:-~/.local/share}/devin/cli/_versions/current/bin/devin`,
      // `current` 链到 `<版本>`
      isPath: (normalized) => DEVIN_VERSION_DIR.test(normalized),
      // 不问确认;`in-process` 不起后台 daemon。只换 `current` 链接,旧版本目录留着,不碰 rc 文件。
      // 后台自动更新拿着锁时它说 "Another update is already in progress; skipping." 也是退出码 0
      args: ["update", "--process-model", "in-process"],
      versionOf: (real) => DEVIN_VERSION_DIR.exec(normalizePath(real))?.[1] ?? null,
      latest: (context) => devinLatest(context),
    },
  },
];

// ---------- 只用 npm 发的 ----------

export const COMMANDCODE_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "command-code",
    product: "Command Code",
    locate: "launch",
    // `cmd update` 往 `npm prefix -g`(PATH 上第一个 npm)里装,服务端的 PATH 不对时会装到别处,所以不用它
    suggest: "cmd update",
  },
];

export const DEEPSEEK_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "acp",
    package: "deepseek-acp",
    product: "DeepSeek Harness",
    locate: "launch",
  },
];

/**
 * Factory Droid 的官方 CLI(@factory/cli,平台二进制是可选依赖)。它自己带自动更新(会换掉正在用的程序),
 * 不替它跑,只建议 `droid update`;npm 装的经 npm 升级。
 */
export const DROID_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "@factory/cli",
    product: "Factory Droid",
    locate: "launch",
    npmArgs: ["--include=optional"],
    suggest: "droid update",
  },
];

// ---------- 只给建议命令的 ----------

/**
 * Hermes 是 git 仓库加 Python 虚拟环境(`~/.hermes/hermes-agent`),`hermes update` 会拉代码、重装依赖、
 * 备份并重启它的 gateway 服务,不带 `--yes` 还会停下来问:不替用户跑,只给命令。也没有可靠的最新版本来源。
 */
export const HERMES_PACKAGES: ReadonlyArray<UpgradePackageSpec> = [
  {
    id: "cli",
    package: "hermes-agent",
    product: "Hermes",
    locate: "launch",
    npm: false,
    suggest: "hermes update",
  },
];
