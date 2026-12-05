import { app, BrowserWindow, dialog, Menu, nativeTheme, session, shell } from "electron";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveLocale } from "@zulv/shared/i18n";
import { defaultEnvFiles, loadEnvFiles } from "@zulv/shared/node/envFile";
import { messages, setLocale } from "./i18n.ts";
import { loadLoginPath } from "./loginShell.ts";
import { externalUrl, isSameOrigin } from "./navigation.ts";
import { desktopPort, portInUseHint } from "./port.ts";
import { startServer, type ServerHandle } from "./serverProcess.ts";

// 桌面壳:主进程拉起服务端子进程,窗口加载服务端托管的同一个网页。
// 服务端拥有文件系统、agent 进程和状态;壳只是个窗口,所以界面里不需要(也没有)任何 Node 权限。

app.setName("zulv");

const root = resolve(import.meta.dirname, "../../..");

loadEnvFiles(process.env, defaultEnvFiles(undefined, undefined, root));
const serverEntry = process.env.ZULV_SERVER_ENTRY ?? join(root, "apps/server/src/bin.ts");
const webDist = process.env.ZULV_WEB_DIST ?? join(root, "apps/web/dist");

let server: ServerHandle | null = null;
let window: BrowserWindow | null = null;
let quitting = false;

function fatal(message: string): never {
  dialog.showErrorBox(messages().startFailedTitle, message);
  app.exit(1);
  throw new Error(message);
}

async function launchServer(): Promise<ServerHandle> {
  if (!existsSync(serverEntry)) fatal(messages().serverEntryMissing(serverEntry));
  if (!existsSync(join(webDist, "index.html"))) fatal(messages().webNotBuilt(webDist));

  // 从 Finder 启动时 PATH 很短,找不到 pi / opencode 之类的命令
  const loginPath = await loadLoginPath(process.env.SHELL ?? "/bin/zsh");
  const port = desktopPort(process.env);
  return startServer({
    // Electron 自带的 Node(24+)能直接跑服务端的 TypeScript,也带 node:sqlite
    command: process.execPath,
    args: ["--disable-warning=ExperimentalWarning", serverEntry],
    env: {
      ...process.env,
      ...(loginPath === null ? {} : { PATH: loginPath }),
      ELECTRON_RUN_AS_NODE: "1",
      // 桌面版用自己的数据目录,不和命令行启动的服务端抢同一个数据库
      ZULV_HOME: process.env.ZULV_HOME ?? join(app.getPath("userData"), "data"),
      // 固定端口:网页的 localStorage 按来源隔离,端口变了设置就丢(见 port.ts)
      ZULV_PORT: String(port),
      ZULV_WEB_DIST: webDist,
      ZULV_EXIT_WITH_PARENT: "1",
      // 未打包(`vp run desktop`)时打开诊断面板,和 `vp run dev` 一样能看到底部的开发信息
      ...(app.isPackaged ? {} : { ZULV_DIAGNOSTICS: process.env.ZULV_DIAGNOSTICS ?? "1" }),
    },
    onLog: (line) => console.log(`[server] ${line}`),
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const hint = portInUseHint(message, port);
    throw hint === null ? error : new Error(`${hint}\n\n${message}`);
  });
}

function createWindow(handle: ServerHandle): void {
  window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: "zulv",
    // 网页加载出来之前的底色:与 Zulv 主题的 bg-app 对齐,避免启动时闪白(值见 apps/web/src/theme/themes.ts)
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#080c16" : "#e6eaf2",
    // macOS:内容延伸到标题栏下面,只留红绿灯;网页自己画标题栏并划出拖拽区(见 apps/web 的 base.css)
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 13 } }
      : {}),
    webPreferences: {
      // 页面只通过同源的 WebSocket 和服务端说话,不需要 preload,也不给它任何 Node 能力
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  });
  // 只许停在服务端的页面上;外部链接交给系统浏览器,窗口不会被带到别的网站
  window.webContents.setWindowOpenHandler(({ url }) => {
    const external = externalUrl(url);
    if (external !== null) void shell.openExternal(external);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (isSameOrigin(url, handle.origin)) return;
    event.preventDefault();
    const external = externalUrl(url);
    if (external !== null) void shell.openExternal(external);
  });
  window.on("closed", () => (window = null));
  void window.loadURL(handle.url);
}

app.on("second-instance", () => {
  if (window === null) return;
  if (window.isMinimized()) window.restore();
  window.focus();
});

// 同一个数据目录只能有一个实例:两个服务端写同一个数据库不安全
if (!app.requestSingleInstanceLock()) app.quit();
else
  void app.whenReady().then(async () => {
    setLocale(resolveLocale(app.getPreferredSystemLanguages()));
    // 网页只需要写剪贴板(复制配对链接);其他权限(摄像头、通知、定位……)一律拒绝
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) =>
      callback(permission === "clipboard-sanitized-write"),
    );
    session.defaultSession.setPermissionCheckHandler(
      (_webContents, permission) => permission === "clipboard-sanitized-write",
    );
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        { role: "appMenu" },
        { role: "editMenu" },
        { role: "viewMenu" },
        { role: "windowMenu" },
      ]),
    );
    if (process.platform === "darwin")
      app.dock?.setIcon(join(root, "apps/desktop/public/icon.png"));

    let handle: ServerHandle;
    try {
      handle = await launchServer();
    } catch (error) {
      return fatal(error instanceof Error ? error.message : String(error));
    }
    server = handle;
    // 服务端意外退出:没有它界面什么也做不了,告诉用户再退出
    void handle.exited.then(({ code, signal }) => {
      if (quitting) return;
      dialog.showErrorBox(
        messages().serverExitedTitle,
        messages().serverExitedBody(messages().exitReason(signal, code)),
      );
      app.exit(1);
    });
    createWindow(handle);

    app.on("activate", () => {
      if (window === null && server !== null) createWindow(server);
    });
  });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// 退出前先让服务端优雅退出(收拾 agent 和终端),再真正退出
app.on("before-quit", (event) => {
  if (quitting || server === null) return;
  event.preventDefault();
  quitting = true;
  void server.stop().finally(() => app.exit(0));
});
