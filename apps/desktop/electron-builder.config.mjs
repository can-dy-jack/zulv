import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// electron-builder 的配置。应用目录是 dist/app(scripts/package.mjs 组装),这里只管怎么装成 .app / .dmg。
// 用 node_modules 里已有的 Electron,不再单独下载一份。
const electronDist = join(
  dirname(createRequire(import.meta.url).resolve("electron/package.json")),
  "dist",
);

/** @type {import("electron-builder").Configuration} */
export default {
  appId: "dev.zulv.desktop",
  productName: "zulv",
  electronDist,
  directories: { app: "dist/app", output: "dist/release" },
  // 应用目录就是编好的文件;不压成 asar,node-pty 的 spawn-helper 要作为可执行文件直接存在
  asar: false,
  files: ["**/*", "node_modules/**/*"],
  artifactName: "zulv-${version}-${os}-${arch}.${ext}",
  mac: {
    category: "public.app-category.developer-tools",
    icon: "public/icon.icns",
    target: ["dmg"],
    // 没有开发者证书:ad-hoc 签名。arm64 的 macOS 不让运行完全没签名的程序
    identity: "-",
    // ad-hoc 签名配 hardened runtime 会因为库校验拒绝加载 node-pty 的 .node;有正式证书和公证时再打开
    hardenedRuntime: false,
  },
};
