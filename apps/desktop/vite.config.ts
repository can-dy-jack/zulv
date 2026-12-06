import { defineConfig } from "vite-plus";

// 打包用(`vp run package`):把桌面壳和服务端各编成一个自包含的 .mjs,放进 dist/app(之后由 electron-builder 装进应用)。
// 不能依赖 node_modules:打包后的应用里没有 pnpm 的软链和 workspace 包。
// 例外:electron 由运行时提供;node-pty 是原生模块,由 scripts/package.mjs 把当前平台的二进制包单独拷进去;
// ws 的两个可选加速模块是 try/require,没装就退回纯 JS。
const external = ["electron", "@lydell/node-pty", "bufferutil", "utf-8-validate"];

const shared = {
  platform: "node" as const,
  format: "esm" as const,
  target: "node24",
  clean: false,
  deps: { neverBundle: external, alwaysBundle: [/^(?!node:)/], onlyBundle: false as const },
};

export default defineConfig({
  pack: [
    { ...shared, name: "shell", entry: { main: "src/main.ts" }, outDir: "dist/app", clean: true },
    {
      ...shared,
      name: "server",
      entry: { bin: "../server/src/bin.ts" },
      outDir: "dist/app/server",
    },
  ],
});
