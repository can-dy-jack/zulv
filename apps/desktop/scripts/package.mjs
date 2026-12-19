import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

// 把桌面版打成安装包:构建网页 → 把壳和服务端编成 .mjs → 组装 dist/app → electron-builder。
// 用法:vp run package [--dir]  (--dir 只出未打成 dmg 的 .app,调试用)
const desktopDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(desktopDir, "../..");
const appDir = join(desktopDir, "dist/app");
const dirOnly = process.argv.includes("--dir");

function run(command, args, cwd, env = process.env) {
  console.log(`\n$ ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env });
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

// node-pty 是原生模块,没法编进 .mjs:连同当前平台的预编译包一起拷进应用目录的 node_modules。
// pnpm 把它们放在同一个 .pnpm/<包名>/node_modules/@lydell/ 下,所以从 node-pty 的真实路径往上找兄弟包。
// 只会带上这台机器的平台;要出别的平台的包,得在那个平台上打。
const serverRequire = createRequire(join(repoRoot, "apps/server/package.json"));
const ptyDir = realpathSync(dirname(serverRequire.resolve("@lydell/node-pty/package.json")));
const binaryName = `node-pty-${process.platform}-${process.arch}`;
const binaryDir = join(dirname(ptyDir), binaryName);
if (!existsSync(binaryDir)) throw new Error(`没有 @lydell/${binaryName}:先在这个平台上 vp install`);
const modules = join(appDir, "node_modules/@lydell");
rmSync(modules, { recursive: true, force: true });
mkdirSync(modules, { recursive: true });
for (const [from, name] of [
  [ptyDir, "node-pty"],
  [binaryDir, binaryName],
])
  cpSync(from, join(modules, name), { recursive: true, dereference: true });

const ptyVersion = JSON.parse(readFileSync(join(ptyDir, "package.json"), "utf8")).version;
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

const builderCli = createRequire(import.meta.url).resolve("electron-builder/cli.js");
run(
  process.execPath,
  [
    builderCli,
    "--config",
    "electron-builder.config.mjs",
    "--mac",
    `--${process.arch}`,
    ...(dirOnly ? ["--dir"] : []),
  ],
  desktopDir,
  // 被 `vp run` 拉起时环境里带着 pnpm 的标记,electron-builder 会按 pnpm 的目录结构去找依赖,找不到
  // dist/app 里手动铺平的 node_modules,转而把 apps/desktop 自己的依赖整份拷进去。去掉标记后按 npm 的平铺结构找。
  { ...process.env, npm_config_user_agent: "", npm_execpath: "" },
);
