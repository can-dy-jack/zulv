import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { launchSpec } from "../../../packages/provider-core/src/server/launch.ts";

// 把桌面版打成安装包:构建网页 → 把壳和服务端编成 .mjs → 组装 dist/app → electron-builder。
// 用法:vp run package [--dir] [--mac|--win|--linux] [--arch=x64|arm64]
//   --dir          只出没压成 dmg / 安装程序的应用目录,调试用
//   不给平台      打当前平台;给了就按那个平台打(见下面 node-pty 和 wine 两段)
//   不给架构      Windows 默认 x64(桌面版基本都是 x64),其余跟着本机
const desktopDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(desktopDir, "../..");
const appDir = join(desktopDir, "dist/app");

const argv = process.argv.slice(2);
const dirOnly = argv.includes("--dir");

/** 我们的平台名 → electron-builder 的 --mac / --win / --linux。 */
const TARGETS = { darwin: "mac", win32: "win", linux: "linux" };
const chosen = Object.keys(TARGETS).filter((platform) => argv.includes(`--${TARGETS[platform]}`));
if (chosen.length > 1)
  throw new Error(
    `一次只打一个平台:${chosen.map((platform) => `--${TARGETS[platform]}`).join(" ")}`,
  );
const targetPlatform = chosen[0] ?? process.platform;
if (!(targetPlatform in TARGETS))
  throw new Error(`不支持 ${targetPlatform},只有 ${Object.keys(TARGETS).join(" / ")}`);
const archFlag = argv.find((arg) => arg.startsWith("--arch="))?.slice("--arch=".length);
const targetArch = archFlag ?? (targetPlatform === "win32" ? "x64" : process.arch);
if (targetArch !== "x64" && targetArch !== "arm64")
  throw new Error(`--arch 只认 x64 / arm64,不认识 ${targetArch}`);

console.log(`\n# 打 ${targetPlatform}-${targetArch} 的包${dirOnly ? "(只出目录)" : ""}`);

// 换平台打的两个坑在开建之前先查出来,免得等几分钟、下完 Electron 才报错。

// 换平台打 Windows 包时不签名(没有证书,而且 macOS / Linux 上签名要 wine):
// 只关签名、不关资源编辑——把图标和版本信息写进 exe 是 electron-builder 自己用 resedit(纯 JS)做的,不需要 wine。
// 别用 signAndEditExecutable=false:那个连资源编辑一起关掉,exe 会留 Electron 默认的图标和版本号。
const crossSigning = targetPlatform === "win32" && process.platform !== "win32";
if (crossSigning)
  console.log("\n# 换平台打 Windows 包:跳过签名(-c.win.signExecutable=false),图标和版本信息照写");

// NSIS 安装程序靠 electron-builder 自带的 makensis,它只有 x64 的 macOS 版:在 Apple Silicon 上要装了 Rosetta 2 才跑得起来。
if (
  targetPlatform === "win32" &&
  !dirOnly &&
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  spawnSync("arch", ["-x86_64", "/usr/bin/true"], { stdio: "ignore" }).status !== 0
)
  throw new Error(
    "打 Windows 安装程序要 Rosetta 2(electron-builder 自带的 makensis 只有 x64):" +
      "先跑 `softwareupdate --install-rosetta --agree-to-license`,或者加 --dir 只出应用目录",
  );

function run(command, args, cwd, env = process.env) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  // 在 Windows 上打包时 vp / npm 可能是 .cmd 垫片,要经 cmd.exe 起(见 launchSpec)
  const launch = launchSpec(command, args, { env });
  const result = spawnSync(launch.command, [...launch.args], {
    cwd,
    stdio: "inherit",
    env,
    ...(launch.shell === true ? { shell: true } : {}),
  });
  if (result.status !== 0)
    throw new Error(`${command} ${args.join(" ")} 失败(退出码 ${result.status})`);
}

run("vp", ["run", "--filter", "@zulv/web", "build"], repoRoot);
run("vp", ["pack"], desktopDir);

cpSync(join(repoRoot, "apps/web/dist"), join(appDir, "web"), { recursive: true });
cpSync(join(desktopDir, "public/icon.png"), join(appDir, "icon.png"));
cpSync(join(desktopDir, "public/trayTemplate.png"), join(appDir, "trayTemplate.png"));
cpSync(join(desktopDir, "public/trayTemplate@2x.png"), join(appDir, "trayTemplate@2x.png"));
// dev 渠道的托盘图标也带上,打包版用 ZULV_CHANNEL=dev 启动时才找得到(见 src/channel.ts)
cpSync(join(desktopDir, "public/trayTemplate-dev.png"), join(appDir, "trayTemplate-dev.png"));
cpSync(join(desktopDir, "public/trayTemplate-dev@2x.png"), join(appDir, "trayTemplate-dev@2x.png"));
// 模型库的快照(价格、模型能力):服务端启动时读它,按"和编出来的 server/bin.mjs 同目录的 models-snapshot.json.gz"找(见 apps/server/src/models)。
cpSync(
  join(repoRoot, "packages/models/data/snapshot.json.gz"),
  join(appDir, "server/models-snapshot.json.gz"),
);

// node-pty 是原生模块,没法编进 .mjs:连同目标平台的预编译包一起拷进应用目录的 node_modules。
// 二进制包按平台分发(@lydell/node-pty-darwin-arm64 这种),pnpm 只装本机那一个:
// 打本平台的包就从 .pnpm 里拿兄弟目录,换平台打就从 npm 取一份同样的版本放到 dist/.cache(核对过名字和版本才用)。
const serverRequire = createRequire(join(repoRoot, "apps/server/package.json"));
// 提示词词云的中文分词(jieba)是个 WASM 文件,编不进 .mjs:和模型快照一样放在 bin.mjs 旁边(见 apps/server/src/usage/promptWords.ts)。
cpSync(
  join(dirname(serverRequire.resolve("jieba-wasm/web")), "jieba_rs_wasm_bg.wasm"),
  join(appDir, "server/jieba_rs_wasm_bg.wasm"),
);
const ptyDir = realpathSync(dirname(serverRequire.resolve("@lydell/node-pty/package.json")));
const ptyMeta = JSON.parse(readFileSync(join(ptyDir, "package.json"), "utf8"));
const ptyVersion = ptyMeta.version;
const binaryName = `node-pty-${targetPlatform}-${targetArch}`;
const binaryPackage = `@lydell/${binaryName}`;

function fetchBinaryPackage(cached) {
  const temp = `${cached}.tmp`;
  rmSync(temp, { recursive: true, force: true });
  mkdirSync(temp, { recursive: true });
  console.log(`\n# 本机没有 ${binaryPackage}@${ptyVersion},从 npm 取一份`);
  run("npm", ["pack", `${binaryPackage}@${ptyVersion}`, "--pack-destination", temp], desktopDir);
  const tarball = readdirSync(temp).find((name) => name.endsWith(".tgz"));
  if (tarball === undefined) throw new Error(`npm pack ${binaryPackage} 没有产出 tarball`);
  run("tar", ["-xzf", join(temp, tarball), "-C", temp], desktopDir);
  const packed = join(temp, "package");
  const meta = JSON.parse(readFileSync(join(packed, "package.json"), "utf8"));
  if (meta.name !== binaryPackage || meta.version !== ptyVersion)
    throw new Error(`${binaryPackage} 的 tarball 里是 ${meta.name}@${meta.version},对不上`);
  rmSync(cached, { recursive: true, force: true });
  mkdirSync(dirname(cached), { recursive: true });
  renameSync(packed, cached);
  rmSync(temp, { recursive: true, force: true });
  return cached;
}

function binaryPackageDir() {
  const cached = join(desktopDir, "dist/.cache", `${binaryName}@${ptyVersion}`);
  if (existsSync(join(cached, "package.json"))) return cached;
  // pnpm 把各个平台的包放在同一个 .pnpm/<包名>/node_modules/@lydell/ 下,所以从 node-pty 的真实路径往上找兄弟包
  const installed = join(dirname(ptyDir), binaryName);
  if (existsSync(join(installed, "package.json"))) return installed;
  if (ptyMeta.optionalDependencies?.[binaryPackage] === undefined)
    throw new Error(
      `@lydell/node-pty ${ptyVersion} 没有 ${targetPlatform}-${targetArch} 的预编译包`,
    );
  return fetchBinaryPackage(cached);
}

const binaryDir = binaryPackageDir();
const modules = join(appDir, "node_modules/@lydell");
rmSync(modules, { recursive: true, force: true });
mkdirSync(modules, { recursive: true });
for (const [from, name] of [
  [ptyDir, "node-pty"],
  [binaryDir, binaryName],
])
  cpSync(from, join(modules, name), { recursive: true, dereference: true });

const desktop = JSON.parse(readFileSync(join(desktopDir, "package.json"), "utf8"));
writeFileSync(
  join(appDir, "package.json"),
  `${JSON.stringify(
    {
      name: "zulv",
      productName: "zulv",
      version: desktop.version,
      description: "zulv desktop",
      author: "can-dy-jack",
      license: "MIT",
      type: "module",
      main: "main.mjs",
      // 声明它,electron-builder 才会把手动拷进去的 node_modules 当成运行时依赖带上
      dependencies: { "@lydell/node-pty": ptyVersion },
    },
    null,
    2,
  )}\n`,
);

// 只有打本机这个平台和架构时才用 node_modules 里那份 Electron(见 electron-builder.config.mjs 的 ZULV_ELECTRON_DIST);
// 换平台或架构打要让 electron-builder 按目标下载,本机这份是别的平台的,拷过去会找不到可执行文件。
const localElectron =
  targetPlatform === process.platform && targetArch === process.arch
    ? join(dirname(createRequire(import.meta.url).resolve("electron/package.json")), "dist")
    : undefined;

const builderCli = createRequire(import.meta.url).resolve("electron-builder/cli.js");
run(
  process.execPath,
  [
    builderCli,
    "--config",
    "electron-builder.config.mjs",
    `--${TARGETS[targetPlatform]}`,
    `--${targetArch}`,
    ...(crossSigning ? ["-c.win.signExecutable=false"] : []),
    ...(dirOnly ? ["--dir"] : []),
  ],
  desktopDir,
  {
    ...process.env,
    // 被 `vp run` 拉起时环境里带着 pnpm 的标记,electron-builder 会按 pnpm 的目录结构去找依赖,找不到
    // dist/app 里手动铺平的 node_modules,转而把 apps/desktop 自己的依赖整份拷进去。去掉标记后按 npm 的平铺结构找。
    npm_config_user_agent: "",
    npm_execpath: "",
    // macOS 那份配置用 ad-hoc 签名(identity: "-");别的平台别去翻本机的证书
    ...(targetPlatform === "darwin" ? {} : { CSC_IDENTITY_AUTO_DISCOVERY: "false" }),
    ...(localElectron === undefined ? {} : { ZULV_ELECTRON_DIST: localElectron }),
  },
);
