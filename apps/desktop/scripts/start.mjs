import { spawn } from "node:child_process";
import { createRequire } from "node:module";

// 用 Electron 启动桌面壳。ELECTRON_RUN_AS_NODE 如果留在环境里(VS Code 一类的终端会设置它),
// Electron 会当成普通 Node 运行,报 "bad option";所以启动前把它去掉。
// 壳自己拉起服务端子进程时,才会为子进程设置它。
const electron = createRequire(import.meta.url)("electron");
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electron, [".", ...process.argv.slice(2)], { stdio: "inherit", env });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal === null ? 0 : 1)));
