import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadOrCreateToken } from "./api/auth.ts";
import { startCore } from "./core.ts";
import { applyPendingRestore } from "./storage/backup.ts";
import { requestClearCaches } from "./storage/desktopCaches.ts";
import { caffeinateHold, windowsAwakeHold } from "./workspace/keepAwake.ts";
import { parseNetworkConfig } from "./api/network.ts";
import { allowedOriginsFor } from "./api/origin.ts";
import { defaultEnvFiles, loadEnvFiles } from "@zulv/shared/node/envFile";
import { createFileLog, logCrashes, teeConsole } from "@zulv/shared/node/fileLog";
import { onAncestorGone } from "@zulv/shared/node/orphan";
import { resolvePort } from "./api/network.ts";
import { createAgentRegistry, type AgentRegistry } from "./agents/agents.ts";
import { createLiveModelCatalog } from "./agents/modelCatalog.ts";
import { loadModelBook, refreshModelBook } from "./models/index.ts";
import { createTitleGenerator } from "./threads/threadTitle.ts";
import { startWsServer } from "./api/ws.ts";

loadEnvFiles(
  process.env,
  defaultEnvFiles(undefined, undefined, fileURLToPath(new URL("../../..", import.meta.url))),
);

// 这几个变量描述"这个服务端自己"(数据目录、端口、日志、渠道……),由桌面壳或 .env 传进来。
// 读成快照后从 process.env 删掉,否则 agent 和终端会继承它们:在 zulv 的终端里再启动一个 zulv(比如开发版),
// 就会拿到宿主的数据目录和端口,两个服务端写同一个数据库。
const SELF_ENV = [
  "ZULV_HOME",
  "ZULV_PORT",
  "ZULV_LOG_DIR",
  "ZULV_WEB_DIST",
  "ZULV_EXIT_WITH_PARENT",
  "ZULV_CHANNEL",
  "ZULV_DESKTOP_DATA_DIR",
] as const;
const self: Partial<Record<(typeof SELF_ENV)[number], string>> = {};
for (const key of SELF_ENV) {
  const value = process.env[key];
  if (value !== undefined) self[key] = value;
  delete process.env[key];
}

const home = self.ZULV_HOME ?? join(homedir(), ".zulv");
mkdirSync(home, { recursive: true });

// 控制台输出同时抄进文件日志,崩溃和未捕获的异常也记下来:打包后的桌面版没有终端,出问题只能看这个文件。
// 桌面壳把 ZULV_LOG_DIR 指到系统日志目录,和它自己的日志放一起。
const logDir = self.ZULV_LOG_DIR ?? join(home, "logs");
const log = createFileLog({
  dir: logDir,
  name: "server.log",
});
teeConsole(log);
logCrashes(log);
log.write("info", `server starting (pid ${process.pid}, node ${process.version}, home ${home})`);

let network;
try {
  network = parseNetworkConfig(process.env);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
const HOST = network.host;
// ZULV_PORT=0:挑一个空闲端口(桌面壳用,避免和别的实例冲突)。允许的来源要用实际端口算,所以得先定下来。
const PORT = await resolvePort(Number(self.ZULV_PORT ?? 27182));
// apps/web 的 Vite dev server 端口(见 apps/web/vite.config.ts)。只有 --dev 启动时才放行它的 Origin。
const DEV_WEB_PORT = 5173;
const DEV_WEB_URL = `http://127.0.0.1:${DEV_WEB_PORT}/`;
const devMode = process.argv.includes("--dev");
// 发行渠道:ZULV_CHANNEL=prod/dev 显式指定(桌面壳会传),不设时 --dev 是 dev、其余是 prod。
const channel =
  self.ZULV_CHANNEL === "dev" || self.ZULV_CHANNEL === "prod"
    ? self.ZULV_CHANNEL
    : devMode
      ? "dev"
      : "prod";
const SHUTDOWN_DEADLINE_MS = 8000;

// 非 dev 时由服务端托管构建好的网页(`vp run build` 之后)。ZULV_WEB_DIST 可以指向别处。
const builtWeb = self.ZULV_WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
const webDist = existsSync(join(builtWeb, "index.html")) ? builtWeb : undefined;

// demo 用的是测试夹具 test/fake-agent.ts,打包版里没有它。ZULV_DEMO_AGENT=1/0 强制开关,不设时开发渠道且夹具在就开
// (--dev 启动的服务端,以及从源码跑的桌面版,后者不带 --dev)。
const fakeAgent = fileURLToPath(new URL("../test/fake-agent.ts", import.meta.url));
const demoAgent =
  process.env.ZULV_DEMO_AGENT === undefined
    ? channel === "dev" && existsSync(fakeAgent)
    : process.env.ZULV_DEMO_AGENT === "1";
let clientCount = (): number => 0;
const modelsCache = join(home, "cache", "models.json.gz");
const models = loadModelBook({ cachePath: modelsCache });
// 设置里导入的备份在打开数据库之前换上
const restored = applyPendingRestore({
  home,
  dbPath: join(home, "zulv.sqlite"),
  attachmentsRoot: join(home, "attachments"),
});
if (restored.status === "applied")
  console.log(`restored a backup; the previous database is ${restored.previous ?? "(none)"}`);
else if (restored.status === "failed")
  console.error(`could not restore the backup, keeping the current data: ${restored.error}`);
const core = startCore({
  dbPath: join(home, "zulv.sqlite"),
  models,
  worktreeRoot: join(home, "worktrees"),
  scratchRoot: join(home, "scratch"),
  attachmentsRoot: join(home, "attachments"),
  pluginsRoot: join(home, "plugins"),
  storage: {
    home,
    logDir,
    profilesDir: join(home, "profiles"),
    sessionsDir: join(home, "pi-sessions"),
    // 桌面壳拉起时:它的 userData 也算进占用,清缓存经 IPC 请壳去做
    ...(self.ZULV_DESKTOP_DATA_DIR === undefined || process.send === undefined
      ? {}
      : {
          desktop: {
            userDataDir: self.ZULV_DESKTOP_DATA_DIR,
            clearCaches: () => requestClearCaches(process),
          },
        }),
  },
  agents: (db) =>
    createAgentRegistry({
      db,
      // demo:模型是 zulv-mercury-1 / zulv-venus-1(可选强度、上下文、fast),报用量,不能自己压缩(演示兜底压缩);提示词带 subagent / bgproc 演示对话详情
      ...(demoAgent
        ? {
            fakeAgentCommand: [
              process.execPath,
              fakeAgent,
              "--usage",
              "--zulv-models",
              "--commands",
              "--subagents",
            ],
          }
        : {}),
      piSessionDir: join(home, "pi-sessions"),
      piExtensionDir: join(home, "pi-extensions"),
      toolsDir: join(home, "tools"),
      profilesDir: join(home, "profiles"),
      // 用模型库补全模型的上下文、输出、模态等 agent 没说的信息(模型库刷新后跟着换)
      modelCatalog: createLiveModelCatalog(models),
    }),
  // 第一条消息之后用线程自己的 agent 起标题(会 spawn 进程)。ZULV_AUTO_TITLE=0 关掉
  ...(process.env.ZULV_AUTO_TITLE === "0"
    ? {}
    : { titleGenerator: (agents: AgentRegistry) => createTitleGenerator({ agents }) }),
  // 后台定时检查 Provider 状态:有客户端连着才查,启动时先查一次。ZULV_AGENT_HEALTH=0 关掉(测试里不想多出子进程)
  ...(process.env.ZULV_AGENT_HEALTH === "0"
    ? {}
    : { agentHealth: { shouldRun: () => clientCount() > 0 } }),
  // 有回合在跑时阻止闲置睡眠(设置里可关):macOS 用 caffeinate,Windows 用 SetThreadExecutionState,
  // Linux 没做。ZULV_KEEP_AWAKE=0 关掉(e2e 里要数 agent 子进程)
  ...(process.env.ZULV_KEEP_AWAKE === "0"
    ? {}
    : process.platform === "darwin"
      ? { keepAwake: caffeinateHold }
      : process.platform === "win32"
        ? { keepAwake: windowsAwakeHold }
        : {}),
});
const agentList = core.agents.list();
console.log(
  `agents: ${agentList.agents
    .filter((agent) => agent.installed && agent.enabled)
    .map((agent) => agent.id)
    .join(", ")} (default: ${agentList.defaultAgentId})`,
);
// 模型库后台刷新:启动时数据超过 7 天就拉一次,之后每天看一次。ZULV_MODELS_OFFLINE=1 不联网(只用本地的快照)
if (process.env.ZULV_MODELS_OFFLINE !== "1") {
  const refreshModels = () => void refreshModelBook(models, { cachePath: modelsCache });
  refreshModels();
  setInterval(refreshModels, 24 * 60 * 60 * 1000).unref();
}
const token = loadOrCreateToken(core.db);
const server = await startWsServer({
  core,
  token,
  host: HOST,
  port: PORT,
  mode: devMode ? "dev" : "prod",
  channel,
  allowedOrigins: new Set([
    ...allowedOriginsFor(devMode ? [PORT, DEV_WEB_PORT] : [PORT]),
    ...network.extraOrigins,
  ]),
  ...(network.publicUrl === undefined ? {} : { publicUrl: network.publicUrl }),
  ...(devMode ? { devWebUrl: DEV_WEB_URL } : webDist === undefined ? {} : { webDist }),
}).catch(async (error: unknown) => {
  if ((error as { code?: string }).code === "EADDRINUSE") {
    console.error(
      `Port ${PORT} on ${HOST} is already in use: another zulv server, or a leftover dev process.\n` +
        `Find the owner with: ${
          process.platform === "win32"
            ? `netstat -ano | findstr :${PORT}`
            : `lsof -nP -iTCP:${PORT} -sTCP:LISTEN`
        }\n` +
        "Set ZULV_PORT to use a different port.",
    );
    await core.close();
    process.exit(1);
  }
  throw error;
});

clientCount = server.clientCount;
console.log(`zulv server: ws://${HOST}:${server.port}/ws`);
if (network.remote)
  console.warn(
    `WARNING: listening on ${HOST}: other machines can reach this server. Anyone with a credential can run commands on this machine.\n` +
      "Use TLS in front of it and prefer scoped pairing links over the owner token.",
  );
if (!devMode && webDist === undefined)
  console.warn(
    "The web UI is not built (apps/web/dist is missing): run `vp run build` to serve it from here.",
  );
const pageBase = devMode
  ? DEV_WEB_URL
  : (network.publicUrl ?? `http://${HOST === "0.0.0.0" ? "127.0.0.1" : HOST}:${server.port}`);
console.log(`open: ${pageBase.replace(/\/$/, "")}/#token=${token}`);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  log.write("info", "shutting down");
  // 兜底:优雅退出卡住(例如在等一个起不来的 agent)时也必须退出,否则会一直占着端口
  setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
  await server.close();
  await core.close();
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
// 桌面壳带着 IPC 通道拉起服务端:通道断了就优雅退出。Windows 上没有能让进程收拾后事的信号
// (壳那边的 kill() 不管什么信号都是直接结束),壳要退出时就断开通道;壳自己意外没了,通道也会断
if (process.send !== undefined) process.once("disconnect", () => void shutdown());

// 开发时由 dev-supervisor 拉起:祖先进程没了(被强杀、终端被关)就自己退出,不留孤儿进程占端口。
if (devMode) onAncestorGone(() => void shutdown());
// 桌面壳拉起时:壳(直接父进程)没了就退出,不管更远的祖先。
else if (self.ZULV_EXIT_WITH_PARENT === "1") onAncestorGone(() => void shutdown(), 1000, 1);
