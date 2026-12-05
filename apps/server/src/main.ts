import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadOrCreateToken } from "./auth.ts";
import { startCore } from "./core.ts";
import { allowedOriginsFor } from "./origin.ts";
import { onAncestorGone } from "@zulv/shared/node/orphan";
import { resolveProvider } from "./providers.ts";
import { startWsServer } from "./ws.ts";

const HOST = "127.0.0.1";
const PORT = Number(process.env.ZULV_PORT ?? 27182);
// apps/web 的 Vite dev server 端口(见 apps/web/vite.config.ts)。只有 --dev 启动时才放行它的 Origin。
const DEV_WEB_PORT = 5173;
const DEV_WEB_URL = `http://127.0.0.1:${DEV_WEB_PORT}/`;
const devMode = process.argv.includes("--dev");
const SHUTDOWN_DEADLINE_MS = 8000;

const home = process.env.ZULV_HOME ?? join(homedir(), ".zulv");
mkdirSync(home, { recursive: true });

const fakeAgent = fileURLToPath(new URL("../test/fake-agent.ts", import.meta.url));
const provider = resolveProvider(
  process.env,
  [process.execPath, fakeAgent],
  join(home, "pi-sessions"),
);
console.log(`provider: ${provider.description}`);

const core = startCore({
  dbPath: join(home, "zulv.sqlite"),
  worktreeRoot: join(home, "worktrees"),
  adapter: provider.adapter,
});
const token = loadOrCreateToken(core.db);
const server = await startWsServer({
  core,
  token,
  host: HOST,
  port: PORT,
  mode: devMode ? "dev" : "prod",
  provider: { id: provider.id, description: provider.description },
  allowedOrigins: allowedOriginsFor(devMode ? [PORT, DEV_WEB_PORT] : [PORT]),
  ...(devMode ? { devWebUrl: DEV_WEB_URL } : {}),
}).catch(async (error: unknown) => {
  if ((error as { code?: string }).code === "EADDRINUSE") {
    console.error(
      `Port ${PORT} on ${HOST} is already in use: another zulv server, or a leftover dev process.\n` +
        `Find the owner with: lsof -nP -iTCP:${PORT} -sTCP:LISTEN\n` +
        "Set ZULV_PORT to use a different port.",
    );
    await core.close();
    process.exit(1);
  }
  throw error;
});

console.log(`zulv server: ws://${HOST}:${server.port}/ws`);
console.log(`open: ${devMode ? DEV_WEB_URL : `http://${HOST}:${server.port}/`}#token=${token}`);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  // 兜底:优雅退出卡住(例如在等一个起不来的 agent)时也必须退出,否则会一直占着端口
  setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
  await server.close();
  await core.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

// 开发时由 dev-supervisor 拉起:祖先进程没了(被强杀、终端被关)就自己退出,不留孤儿进程占端口。
if (devMode) onAncestorGone(() => void shutdown());
