import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadOrCreateToken } from "./auth.ts";
import { startCore } from "./core.ts";
import { allowedOriginsFor } from "./origin.ts";
import { createAcpAdapter } from "./provider/acpAdapter.ts";
import { startWsServer } from "./ws.ts";

const HOST = "127.0.0.1";
const PORT = Number(process.env.ZULV_PORT ?? 3002);
// apps/web 的 Vite dev server 端口(见 apps/web/vite.config.ts)。只有 --dev 启动时才放行它的 Origin。
const DEV_WEB_PORT = 5173;
const DEV_WEB_URL = `http://127.0.0.1:${DEV_WEB_PORT}/`;
const devMode = process.argv.includes("--dev");

const home = process.env.ZULV_HOME ?? join(homedir(), ".zulv");
mkdirSync(home, { recursive: true });

// ZULV_AGENT_COMMAND 是任意 ACP agent 的命令行(按空白切分,不经过 shell),例如 "claude-agent-acp"。
const fakeAgent = fileURLToPath(new URL("../test/fake-agent.ts", import.meta.url));
const configured = process.env.ZULV_AGENT_COMMAND?.trim().split(/\s+/).filter(Boolean) ?? [];
if (configured.length === 0)
  console.warn("ZULV_AGENT_COMMAND is not set; using the built-in fake agent.");
const [command = process.execPath, ...args] =
  configured.length > 0 ? configured : [process.execPath, fakeAgent];

const core = startCore({
  dbPath: join(home, "zulv.sqlite"),
  adapter: createAcpAdapter({ connect: (cwd) => ({ command, args, cwd }) }),
});
const token = loadOrCreateToken(core.db);
const server = await startWsServer({
  core,
  token,
  host: HOST,
  port: PORT,
  allowedOrigins: allowedOriginsFor(devMode ? [PORT, DEV_WEB_PORT] : [PORT]),
  ...(devMode ? { devWebUrl: DEV_WEB_URL } : {}),
});

console.log(`zulv server: ws://${HOST}:${server.port}/ws`);
console.log(`open: ${devMode ? DEV_WEB_URL : `http://${HOST}:${server.port}/`}#token=${token}`);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  await server.close();
  await core.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
