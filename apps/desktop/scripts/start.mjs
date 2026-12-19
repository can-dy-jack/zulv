import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { CHANNEL_PROFILES, resolveChannel } from "../src/channel.ts";

// 用 Electron 启动桌面壳。ELECTRON_RUN_AS_NODE 如果留在环境里(VS Code 一类的终端会设置它),
// Electron 会当成普通 Node 运行,报 "bad option";所以启动前把它去掉。
// 壳自己拉起服务端子进程时,才会为子进程设置它。
const electron = createRequire(import.meta.url)("electron");
const desktopDir = resolve(import.meta.dirname, "..");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

// 从源码启动默认是 dev 渠道(ZULV_CHANNEL=prod 可以改):.app 副本的名字和图标跟着渠道走,
// 菜单栏、Dock、⌘Tab 里一眼能和装好的打包版区分开。
const profile = CHANNEL_PROFILES[resolveChannel(env, false)];
const APP_NAME = profile.name;
// 改了下面打补丁的内容就加一,让已有的副本重建
const BUNDLE_VERSION = 2;

function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")}: ${result.stderr}`.trim());
}

/**
 * macOS 菜单栏第一个菜单、Dock、⌘Tab、"关于"窗口里的应用名取自 .app 的 Info.plist(CFBundleName),
 * 不看 app.setName 和菜单模板的 label。开发时跑的是 node_modules 里的 Electron.app,名字就是 "Electron"。
 * 所以复制一份到 .electron-runtime/zulv.app,改名、换图标、重新 ad-hoc 签名(改了 Info.plist 原签名就失效了)。
 * 可执行文件名仍是 Electron:app.isPackaged 依然是 false,行为和直接跑 electron 一样。
 */
function macAppBundle(electronBinary) {
  const source = resolve(dirname(electronBinary), "../..");
  const runtimeDir = join(desktopDir, ".electron-runtime");
  const target = join(runtimeDir, `${APP_NAME}.app`);
  const binary = join(target, "Contents/MacOS", "Electron");
  const icon = join(desktopDir, "public", profile.icon.replace(/\.png$/, ".icns"));
  const metadataPath = join(runtimeDir, `metadata-${APP_NAME}.json`);
  const metadata = JSON.stringify({
    version: BUNDLE_VERSION,
    source,
    sourceMtimeMs: statSync(source).mtimeMs,
    iconMtimeMs: statSync(icon).mtimeMs,
  });
  if (
    existsSync(binary) &&
    existsSync(metadataPath) &&
    readFileSync(metadataPath, "utf8") === metadata
  )
    return binary;

  rmSync(target, { recursive: true, force: true });
  // 不加 verbatimSymlinks 的话 Framework 里的符号链接会指到包外面,helper 进程会崩
  cpSync(source, target, { recursive: true, verbatimSymlinks: true });
  const plist = join(target, "Contents/Info.plist");
  for (const key of ["CFBundleName", "CFBundleDisplayName"])
    run("plutil", ["-replace", key, "-string", APP_NAME, plist]);
  cpSync(icon, join(target, "Contents/Resources/electron.icns"));
  run("codesign", ["--force", "--deep", "--sign", "-", "--timestamp=none", target]);
  writeFileSync(metadataPath, metadata);
  return binary;
}

const command = process.platform === "darwin" ? macAppBundle(electron) : electron;
const child = spawn(command, [".", ...process.argv.slice(2)], {
  cwd: desktopDir,
  stdio: "inherit",
  env,
});
// 信号只转发不够:GUI 版 Electron 有时会吞掉 SIGINT,超时后强杀,保证脚本自己能退出。
let forwarding = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    if (forwarding) return;
    forwarding = true;
    child.kill(signal);
    setTimeout(() => child.kill("SIGKILL"), 3000).unref();
  });
}
// 兜底:脚本自己一死(被强杀、终端关闭),子进程必须跟着死,别留孤儿。
process.on("exit", () => child.kill("SIGKILL"));
// 用户主动停止(收到并转发了信号)算正常退出,否则 vp run 会把这个任务记成失败。
child.on("exit", (code, signal) =>
  process.exit(forwarding ? 0 : (code ?? (signal === null ? 0 : 1))),
);
