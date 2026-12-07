import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  nativeTheme,
  session,
  shell,
  type WebContents,
} from "electron";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { isLocale, resolveLocale } from "@zulv/shared/i18n";
import { defaultEnvFiles, loadEnvFiles } from "@zulv/shared/node/envFile";
import { MENU_COMMAND_EVENT } from "@zulv/shared/shortcuts";
import { getLocale, messages, setLocale } from "./i18n.ts";
import { loadLoginPath } from "./loginShell.ts";
import { buildMenuTemplate } from "./menu.ts";
import { externalUrl, isSameOrigin } from "./navigation.ts";
import { desktopPort, portInUseHint } from "./port.ts";
import { startServer, type ServerHandle } from "./serverProcess.ts";

// 桌面壳:主进程拉起服务端子进程,窗口加载服务端托管的同一个网页。
// 服务端拥有文件系统、agent 进程和状态;壳只是个窗口,所以界面里不需要(也没有)任何 Node 权限。

app.setName("zulv");
// macOS 的"关于"窗口默认读 .app 的 Info.plist,开发时那是 Electron 自己的版本号:改成应用的版本(package.json),
// 括号里(macOS 的 build 号位置)放 Electron 版本,排查问题时用得上
app.setAboutPanelOptions({
  applicationName: "zulv",
  applicationVersion: app.getVersion(),
  version: `Electron ${process.versions.electron}`,
});

// 开发时从仓库里直接跑源码;打包后 `scripts/package.mjs` 把编好的服务端和网页放在应用目录里(app.getAppPath())
const root = resolve(import.meta.dirname, "../../..");

// 打包版不在仓库里,当前目录也是随启动方式变的(Finder 里是 /):只认 ~/.zulv/.env
loadEnvFiles(
  process.env,
  app.isPackaged ? [join(homedir(), ".zulv", ".env")] : defaultEnvFiles(undefined, undefined, root),
);
const serverEntry =
  process.env.ZULV_SERVER_ENTRY ??
  (app.isPackaged
    ? join(app.getAppPath(), "server/bin.mjs")
    : join(root, "apps/server/src/bin.ts"));
const webDist =
  process.env.ZULV_WEB_DIST ??
  (app.isPackaged ? join(app.getAppPath(), "web") : join(root, "apps/web/dist"));

let server: ServerHandle | null = null;
let window: BrowserWindow | null = null;
let quitting = false;

// 兜底:主进程被信号直接杀死时 before-quit 不会走,'exit' 里同步 SIGKILL 服务端,
// 避免留下孤儿进程占端口(正常退出走 before-quit 里的 server.stop())。
process.on("exit", () => server?.kill());
// 开发时终端 Ctrl+C / 脚本转发的信号:走正常退出流程(before-quit 里优雅停服务端),退出码为 0。
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.quit());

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

function installMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate({
        platform: process.platform,
        appName: app.getName(),
        messages: messages().menu,
        runCommand,
      }),
    ),
  );
}

function revealWindow(target: BrowserWindow): void {
  if (target.isMinimized()) target.restore();
  target.focus();
}

/** 菜单点了某个命令:没有 preload,只能在页面里派发事件,由网页的 useShortcutHost 按 id 执行。 */
function runCommand(id: string): void {
  if (window === null) {
    // macOS 上关了窗口应用还在,菜单仍可点:先把窗口开回来
    if (server !== null) createWindow(server);
    return;
  }
  revealWindow(window);
  const event = `new CustomEvent(${JSON.stringify(MENU_COMMAND_EVENT)}, { detail: ${JSON.stringify(id)} })`;
  void window.webContents.executeJavaScript(`window.dispatchEvent(${event})`).catch(() => {});
}

/** 菜单跟网页用同一种语言:网页的语言偏好存在它自己的 localStorage 里,主进程只能读 `<html lang>`。 */
async function syncLocaleFromPage(contents: WebContents): Promise<void> {
  const lang: unknown = await contents
    .executeJavaScript("document.documentElement.lang")
    .catch(() => null);
  if (!isLocale(lang) || lang === getLocale()) return;
  setLocale(lang);
  installMenu();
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
  // 页面加载完读一次;在设置里改了语言,之后切路由(pushState)时也会跟上
  const { webContents } = window;
  webContents.on("did-finish-load", () => void syncLocaleFromPage(webContents));
  webContents.on("did-navigate-in-page", () => void syncLocaleFromPage(webContents));
  window.on("closed", () => (window = null));
  void window.loadURL(handle.url);
}

app.on("second-instance", () => {
  if (window !== null) revealWindow(window);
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
    installMenu();
    // 打包后 Dock 图标来自 .app 自己的图标,只有开发时(跑的是 Electron.app)要手动设
    if (process.platform === "darwin" && !app.isPackaged)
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
