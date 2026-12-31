import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  Menu,
  nativeTheme,
  screen,
  session,
  shell,
  type WebContents,
} from "electron";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isLocale, resolveLocale } from "@zulv/shared/i18n";
import { defaultEnvFiles, loadEnvFiles } from "@zulv/shared/node/envFile";
import { createFileLog, logCrashes, teeConsole } from "@zulv/shared/node/fileLog";
import {
  BROWSER_COMMAND_EVENT,
  BROWSER_OPEN_EVENT,
  BROWSER_PARTITION,
  type BrowserCommandDetail,
  type BrowserOpenDetail,
} from "@zulv/shared/browser";
import { MENU_COMMAND_EVENT } from "@zulv/shared/shortcuts";
import {
  overlayColors,
  parseTitlebarAction,
  TITLEBAR_OVERLAY_HEIGHT,
  type TitlebarAction,
} from "@zulv/shared/titlebar";
import { parseTrayAction, TRAY_STATE_EVENT } from "@zulv/shared/tray";
import {
  browserUserAgent,
  buildGuestContextMenu,
  guestPermissionAllowed,
  guestShortcut,
  hardenWebviewAttach,
} from "./browserGuest.ts";
import { getLocale, messages, setLocale } from "./i18n.ts";
import { loadLoginPath } from "./loginShell.ts";
import { buildMenuTemplate } from "./menu.ts";
import { externalUrl, guestNavigationAllowed, isSameOrigin } from "./navigation.ts";
import { CHANNEL_PROFILES, resolveChannel } from "./channel.ts";
import { desktopPort, portInUseHint } from "./port.ts";
import { startServer, type ServerHandle } from "./serverProcess.ts";
import { createTrayController, type TrayController } from "./trayHost.ts";
import { pruneStaleWebCache } from "./webCache.ts";
import {
  MIN_WINDOW_SIZE,
  parseWindowState,
  resolveInitialBounds,
  sameWindowState,
  type WindowState,
} from "./windowState.ts";

// 桌面壳:主进程拉起服务端子进程,窗口加载服务端托管的同一个网页。
// 服务端拥有文件系统、agent 进程和状态;壳只是个窗口,所以界面里不需要(也没有)任何 Node 权限。

// 开发时从仓库里直接跑源码;打包后 `scripts/package.mjs` 把编好的服务端和网页放在应用目录里(app.getAppPath())
const root = resolve(import.meta.dirname, "../../..");

// 打包版不在仓库里,当前目录也是随启动方式变的(Finder 里是 /):只认 ~/.zulv/.env
loadEnvFiles(
  process.env,
  app.isPackaged ? [join(homedir(), ".zulv", ".env")] : defaultEnvFiles(undefined, undefined, root),
);

// 渠道(prod / dev,见 channel.ts)决定应用名、userData、端口、日志目录和图标。
// 必须在读任何路径(userData、logs)和申请单实例锁之前定下来,所以排在最前面,env 文件读完之后。
const channel = resolveChannel(process.env, app.isPackaged);
const profile = CHANNEL_PROFILES[channel];
app.setName(profile.name);
app.setPath("userData", join(app.getPath("appData"), profile.userDataDir));
// Windows 的通知要靠 AppUserModelID 认出是哪个应用,而且要和应用快捷方式上的一致(electron-builder 的 appId),
// 否则通知中心收下了也不显示
if (process.platform === "win32") app.setAppUserModelId("dev.zulv.desktop");
// macOS 的"关于"窗口默认读 .app 的 Info.plist,开发时那是 Electron 自己的版本号:改成应用的版本(package.json),
// 括号里(macOS 的 build 号位置)放 Electron 版本,排查问题时用得上
app.setAboutPanelOptions({
  applicationName: profile.name,
  applicationVersion: app.getVersion(),
  version: `Electron ${process.versions.electron}`,
});

// 文件日志:打包后没有终端,崩溃只能靠它排查。服务端也写到同一个目录(`ZULV_LOG_DIR`,见 launchServer),菜单"帮助 → 打开日志目录"
const logDir = app.getPath("logs");
const log = createFileLog({ dir: logDir, name: "desktop.log" });
teeConsole(log);
logCrashes(log);
log.write(
  "info",
  `${profile.name} ${app.getVersion()} starting (electron ${process.versions.electron}, ${process.platform} ${process.arch}, ${app.isPackaged ? "packaged" : "from source"}, channel ${channel})`,
);
// 窗口的渲染进程、GPU 等子进程崩了:页面白屏或卡死,用户什么也看不到,至少留下原因
app.on("render-process-gone", (_event, contents, details) =>
  log.write(
    "error",
    `renderer gone: ${details.reason} (exit code ${details.exitCode})`,
    contents.getURL(),
  ),
);
app.on("child-process-gone", (_event, details) =>
  log.write(
    "error",
    `${details.type} process gone: ${details.reason} (exit code ${details.exitCode})`,
  ),
);

const serverEntry =
  process.env.ZULV_SERVER_ENTRY ??
  (app.isPackaged
    ? join(app.getAppPath(), "server/bin.mjs")
    : join(root, "apps/server/src/bin.ts"));
const webDist =
  process.env.ZULV_WEB_DIST ??
  (app.isPackaged ? join(app.getAppPath(), "web") : join(root, "apps/web/dist"));
const assetsDir = app.isPackaged ? app.getAppPath() : join(root, "apps/desktop/public");
const trayIconPath = join(assetsDir, profile.trayIcon);

let server: ServerHandle | null = null;
let window: BrowserWindow | null = null;
let trayController: TrayController | null = null;
let pendingCommand: string | null = null;
let quitting = false;
/** 把窗口当前状态立刻写盘(关窗口、退出前调用);窗口没了就什么也不做。 */
let flushWindowState: () => void = () => {};

// 兜底:主进程被信号直接杀死时 before-quit 不会走,'exit' 里同步 SIGKILL 服务端,
// 避免留下孤儿进程占端口(正常退出走 before-quit 里的 server.stop())。
process.on("exit", () => server?.kill());
// 开发时终端 Ctrl+C / 脚本转发的信号:走正常退出流程(before-quit 里优雅停服务端),退出码为 0。
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.quit());

function fatal(message: string): never {
  log.write("fatal", message);
  dialog.showErrorBox(messages().startFailedTitle, message);
  app.exit(1);
  throw new Error(message);
}

async function launchServer(): Promise<ServerHandle> {
  if (!existsSync(serverEntry)) fatal(messages().serverEntryMissing(serverEntry));
  if (!existsSync(join(webDist, "index.html"))) fatal(messages().webNotBuilt(webDist));

  // 从 Finder 启动时 PATH 很短,找不到 pi / opencode 之类的命令
  const loginPath = await loadLoginPath(process.env.SHELL ?? "/bin/zsh");
  const port = desktopPort(process.env, channel);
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
      // 设置 → 存储空间要把窗口和内置浏览器占的地方也算上
      ZULV_DESKTOP_DATA_DIR: app.getPath("userData"),
      // 固定端口:网页的 localStorage 按来源隔离,端口变了设置就丢(见 port.ts)
      ZULV_PORT: String(port),
      // 服务端据此告诉网页自己是哪个渠道(dev 渠道的网页会换标题、图标并显示 DEV 角标)
      ZULV_CHANNEL: channel,
      ZULV_WEB_DIST: webDist,
      ZULV_EXIT_WITH_PARENT: "1",
      ZULV_LOG_DIR: process.env.ZULV_LOG_DIR ?? logDir,
    },
    // 直接写 stdout:服务端自己已经写了 server.log,别再经 console 抄进 desktop.log 里重复一份
    onLog: (line) => process.stdout.write(`[server] ${line}\n`),
    clearCaches,
  }).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const hint = portInUseHint(message, port);
    throw hint === null ? error : new Error(`${hint}\n\n${message}`);
  });
}

/** 等清缓存最多这么久:清一个很大的缓存在慢盘上可能要好几秒,超时就先开窗口,让它在后台清完。 */
const WEB_CACHE_PRUNE_WAIT_MS = 3000;

/** 网页换了构建就清掉主窗口里旧版本的缓存(见 webCache.ts)。只记日志,不挡启动。 */
async function pruneWebCache(): Promise<void> {
  const started = Date.now();
  try {
    const result = await pruneStaleWebCache({
      assetsDir: join(webDist, "assets"),
      stateFile: join(app.getPath("userData"), "web-cache.json"),
      clear: async () => {
        await Promise.all([
          session.defaultSession.clearCache(),
          session.defaultSession.clearCodeCaches({}),
        ]);
      },
    });
    if (result === "cleared")
      log.write(
        "info",
        `cleared the window cache for a new web build (${Date.now() - started} ms)`,
      );
  } catch (error) {
    log.write("warn", "clearing the window cache failed", error);
  }
}

function installMenu(): void {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      buildMenuTemplate({
        platform: process.platform,
        appName: app.getName(),
        messages: messages().menu,
        runCommand,
        openLogs: () => void shell.openPath(logDir),
        clearBrowserData: () => void clearBrowserData(),
        ...(trayController === null
          ? {}
          : {
              menuBarIcon: {
                enabled: trayController.isEnabled(),
                toggle: () => trayController?.toggleEnabled(),
              },
            }),
      }),
    ),
  );
}

/** 设置 → 存储空间里的"清理缓存":只清缓存,内置浏览器的 Cookie 和网站数据保留。 */
async function clearCaches(): Promise<void> {
  const browserSession = session.fromPartition(BROWSER_PARTITION);
  await Promise.all([
    browserSession.clearCache(),
    browserSession.clearCodeCaches({}),
    browserSession.clearStorageData({
      storages: ["serviceworkers", "cachestorage", "shadercache"],
    }),
    session.defaultSession.clearCache(),
    session.defaultSession.clearCodeCaches({}),
  ]);
}

/** 菜单"清除内置浏览器数据…":先确认,再清掉内置浏览器分区里的 Cookie、存储和缓存。 */
async function clearBrowserData(): Promise<void> {
  const m = messages().browser;
  const options = {
    type: "warning" as const,
    message: m.clearDataTitle,
    detail: m.clearDataDetail,
    buttons: [m.clearDataConfirm, m.cancel],
    defaultId: 1,
    cancelId: 1,
  };
  const { response } = await (window === null
    ? dialog.showMessageBox(options)
    : dialog.showMessageBox(window, options));
  if (response !== 0) return;
  const browserSession = session.fromPartition(BROWSER_PARTITION);
  await Promise.all([browserSession.clearStorageData(), browserSession.clearCache()]).catch(
    (error: unknown) => console.error("clearing browser data failed", error),
  );
}

/** 在页面里派发一个带 detail 的 CustomEvent(没有 preload,主进程 → 页面只有这一条路)。 */
function dispatchToPage(contents: WebContents, name: string, detail: unknown): void {
  const event = `new CustomEvent(${JSON.stringify(name)}, { detail: ${JSON.stringify(detail)} })`;
  void contents.executeJavaScript(`window.dispatchEvent(${event})`).catch(() => {});
}

/** 内置浏览器分区:权限只给剪贴板写和全屏;UA 去掉 Electron 标记。证书错误走 Electron 默认(拒绝)。 */
function setupBrowserSession(): void {
  const browserSession = session.fromPartition(BROWSER_PARTITION);
  browserSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(guestPermissionAllowed(permission)),
  );
  browserSession.setPermissionCheckHandler((_contents, permission) =>
    guestPermissionAllowed(permission),
  );
  browserSession.setUserAgent(browserUserAgent(browserSession.getUserAgent()));
}

/**
 * 页面里的 `<webview>`(右侧面板的浏览器标签页):挂载前强制加固(见 browserGuest.ts),
 * 挂上以后管住它的弹窗、导航、右键菜单和快捷键。
 */
function attachBrowserGuests(embedder: WebContents): void {
  embedder.on("will-attach-webview", (event, webPreferences, params) => {
    if (!hardenWebviewAttach(webPreferences, params)) event.preventDefault();
  });
  embedder.on("did-attach-webview", (_event, guest) => {
    // 不开新窗口:交给页面在新标签页里打开
    guest.setWindowOpenHandler(({ url }) => {
      if (guestNavigationAllowed(url) && url !== "about:blank")
        dispatchToPage(embedder, BROWSER_OPEN_EVENT, {
          webContentsId: guest.id,
          url,
        } satisfies BrowserOpenDetail);
      return { action: "deny" };
    });
    const blockNonWeb = (event: { preventDefault: () => void }, url: string) => {
      if (!guestNavigationAllowed(url)) event.preventDefault();
    };
    guest.on("will-navigate", blockNonWeb);
    guest.on("will-redirect", blockNonWeb);
    guest.on("context-menu", (_event, params) => {
      const history = guest.navigationHistory;
      Menu.buildFromTemplate(
        buildGuestContextMenu(params, messages().browser, {
          canGoBack: history.canGoBack(),
          canGoForward: history.canGoForward(),
          back: () => history.goBack(),
          forward: () => history.goForward(),
          reload: () => guest.reload(),
          copyText: (text) => clipboard.writeText(text),
          openExternal: (url) => void shell.openExternal(url),
          inspect: (x, y) => guest.inspectElement(x, y),
        }),
      ).popup();
    });
    guest.on("before-input-event", (event, input) => {
      const shortcut = guestShortcut(input, process.platform);
      if (shortcut === null) return;
      event.preventDefault();
      if ("browser" in shortcut)
        dispatchToPage(embedder, BROWSER_COMMAND_EVENT, {
          webContentsId: guest.id,
          command: shortcut.browser,
        } satisfies BrowserCommandDetail);
      else dispatchToPage(embedder, MENU_COMMAND_EVENT, shortcut.app);
    });
  });
}

function revealWindow(target: BrowserWindow): void {
  if (target.isMinimized()) target.restore();
  target.focus();
}

function syncTrayStateToPage(): void {
  if (window === null || window.isDestroyed() || trayController === null) return;
  dispatchToPage(window.webContents, TRAY_STATE_EVENT, { enabled: trayController.isEnabled() });
}

function openMainWindow(): void {
  if (window === null) {
    if (server !== null) createWindow(server);
    return;
  }
  revealWindow(window);
}

/** 菜单点了某个命令:没有 preload,只能在页面里派发事件,由网页的 useShortcutHost 按 id 执行。 */
function runCommand(id: string): void {
  if (window === null) {
    // macOS 上关了窗口应用还在,菜单或托盘仍可点:先把窗口开回来,加载后再补发命令
    if (server !== null) {
      pendingCommand = id;
      createWindow(server);
    }
    return;
  }
  revealWindow(window);
  dispatchToPage(window.webContents, MENU_COMMAND_EVENT, id);
}

/** 菜单跟网页用同一种语言:网页的语言偏好存在它自己的 localStorage 里,主进程只能读 `<html lang>`。 */
async function syncLocaleFromPage(contents: WebContents): Promise<void> {
  const lang: unknown = await contents
    .executeJavaScript("document.documentElement.lang")
    .catch(() => null);
  if (!isLocale(lang) || lang === getLocale()) return;
  setLocale(lang);
  installMenu();
  trayController?.refreshLocale();
}

/**
 * Windows 用 Window Controls Overlay:系统标题栏和菜单栏去掉,内容延伸到顶,右上角留系统的最小化 / 最大化 / 关闭,
 * 标题栏那一行由网页自己画(见 @zulv/shared/titlebar)。按钮的底色透明、符号颜色由网页按主题报上来。
 */
const titlebarOverlay = process.platform === "win32";

/** 网页报颜色之前(页面还没加载)的样子:和窗口的 backgroundColor 一样按系统深浅色选。 */
function initialTitlebarOverlay(): Electron.TitleBarOverlay {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    ...overlayColors(dark ? "#080c16" : "#e6eaf2", dark ? "#a1a1a8" : "#52525b"),
    height: TITLEBAR_OVERLAY_HEIGHT,
  };
}

/** 网页发来的标题栏动作。页面缩放后 CSS px 不再等于 DIP:高度和菜单位置都乘上缩放倍数。 */
function applyTitlebarAction(target: BrowserWindow, action: TitlebarAction): void {
  if (!titlebarOverlay || target.isDestroyed()) return;
  const zoom = target.webContents.getZoomFactor();
  if (action.kind === "overlay") {
    target.setTitleBarOverlay({
      ...overlayColors(action.background, action.symbol),
      height: Math.round(TITLEBAR_OVERLAY_HEIGHT * zoom),
    });
    return;
  }
  Menu.getApplicationMenu()?.popup({
    window: target,
    x: Math.round(action.x * zoom),
    y: Math.round(action.y * zoom),
  });
}

const WINDOW_STATE_SAVE_DELAY_MS = 500;

function windowStateFile(): string {
  return join(app.getPath("userData"), "window-state.json");
}

function loadWindowState(): WindowState | null {
  try {
    return parseWindowState(JSON.parse(readFileSync(windowStateFile(), "utf8")));
  } catch {
    return null;
  }
}

/** 窗口当前状态;最大化或全屏时 bounds 取还原后的大小。最小化的窗口在部分平台上报的是旧值,返回 null 沿用之前的。 */
function readWindowState(target: BrowserWindow): WindowState | null {
  if (target.isDestroyed() || target.isMinimized()) return null;
  const maximized = target.isMaximized();
  const { x, y, width, height } =
    maximized || target.isFullScreen() ? target.getNormalBounds() : target.getBounds();
  return parseWindowState({
    bounds: {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.round(width),
      height: Math.round(height),
    },
    maximized,
  });
}

/** 记住窗口的位置、大小和是否最大化:变化时防抖写盘,关窗口和退出时立即写。 */
function trackWindowState(target: BrowserWindow, initial: WindowState | null): void {
  let last = initial;
  let timer: NodeJS.Timeout | null = null;
  const save = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const state = readWindowState(target);
    if (state === null || (last !== null && sameWindowState(state, last))) return;
    last = state;
    try {
      writeFileSync(windowStateFile(), JSON.stringify(state));
    } catch {
      // 写不了(磁盘满、权限)只是下次不记得窗口大小,不值得打扰用户
    }
  };
  const schedule = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(save, WINDOW_STATE_SAVE_DELAY_MS);
  };
  target.on("resize", schedule);
  target.on("move", schedule);
  target.on("maximize", schedule);
  target.on("unmaximize", schedule);
  target.on("close", save);
  flushWindowState = save;
}

function createWindow(handle: ServerHandle): void {
  const saved = loadWindowState();
  const maximized = saved?.maximized ?? false;
  window = new BrowserWindow({
    ...resolveInitialBounds(
      saved,
      screen.getAllDisplays().map((display) => display.bounds),
    ),
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    // 上次是最大化:先不显示,下面 maximize() 会把它以最大化的样子显示出来,避免先闪一下普通大小
    show: !maximized,
    title: profile.name,
    // 网页加载出来之前的底色:与 Zulv 主题的 bg-app 对齐,避免启动时闪白(值见 apps/web/src/theme/themes.ts)
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#080c16" : "#e6eaf2",
    // macOS:内容延伸到标题栏下面,只留红绿灯;网页自己画标题栏并划出拖拽区(见 apps/web 的 base.css)
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset" as const, trafficLightPosition: { x: 16, y: 13 } }
      : {
          // 别的平台:窗口和任务栏用应用图标(打包后 exe 里也是这张,开发时跑的是 Electron.app 才需要显式给)
          icon: join(assetsDir, profile.icon),
          // Windows:同样延伸到顶,右上角是系统的窗口按钮(Window Controls Overlay),菜单栏不显示
          ...(titlebarOverlay
            ? { titleBarStyle: "hidden" as const, titleBarOverlay: initialTitlebarOverlay() }
            : {}),
        }),
    webPreferences: {
      // 页面只通过同源的 WebSocket 和服务端说话,不需要 preload,也不给它任何 Node 能力
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // 右侧面板的内置浏览器用 <webview>;每个 webview 挂载前都会被强制加固(attachBrowserGuests)
      webviewTag: true,
    },
  });
  attachBrowserGuests(window.webContents);
  const target = window;
  // 只许停在服务端的页面上;内部动作交给主进程,外部链接交给系统浏览器,窗口不会被带到别的网站
  window.webContents.setWindowOpenHandler(({ url }) => {
    const titlebarAction = parseTitlebarAction(url);
    if (titlebarAction !== null) {
      applyTitlebarAction(target, titlebarAction);
      return { action: "deny" };
    }
    const trayAction = parseTrayAction(url);
    if (trayAction === "show-icon" || trayAction === "hide-icon") {
      trayController?.setEnabled(trayAction === "show-icon");
      return { action: "deny" };
    }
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
  webContents.on("did-finish-load", () => {
    void syncLocaleFromPage(webContents);
    syncTrayStateToPage();
    if (pendingCommand !== null) {
      const commandId = pendingCommand;
      pendingCommand = null;
      // 等 React 首帧挂好 useShortcutHost 再派发
      setTimeout(() => {
        if (!webContents.isDestroyed()) dispatchToPage(webContents, MENU_COMMAND_EVENT, commandId);
      }, 150);
    }
  });
  webContents.on("did-navigate-in-page", () => void syncLocaleFromPage(webContents));
  webContents.on("unresponsive", () => log.write("warn", "window became unresponsive"));
  webContents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
    if (isMainFrame) log.write("error", `page failed to load: ${description} (${code})`, url);
  });
  window.on("closed", () => (window = null));
  trackWindowState(window, saved);
  if (maximized) window.maximize();
  void window.loadURL(handle.url);
}

app.on("second-instance", () => {
  // 正在退出时窗口已经藏起来,别再把它显示出来
  if (quitting) return;
  if (window !== null) revealWindow(window);
});

// 同一个数据目录只能有一个实例:两个服务端写同一个数据库不安全
if (!app.requestSingleInstanceLock()) app.quit();
else
  void app.whenReady().then(async () => {
    setLocale(resolveLocale(app.getPreferredSystemLanguages()));
    // 网页只需要写剪贴板(复制配对链接)、弹系统通知(回复完成、需要审批)和读取本机字体列表(外观设置);其他权限一律拒绝
    const allowed = (permission: string) =>
      permission === "clipboard-sanitized-write" ||
      permission === "notifications" ||
      permission === "local-fonts";
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) =>
      callback(allowed(permission)),
    );
    session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
      allowed(permission),
    );
    setupBrowserSession();
    installMenu();
    // 打包后 Dock 图标来自 .app 自己的图标,只有开发时(跑的是 Electron.app)要手动设
    if (process.platform === "darwin" && !app.isPackaged)
      app.dock?.setIcon(join(assetsDir, profile.icon));

    // 和服务端启动同时进行,窗口加载之前等它做完(最多等 WEB_CACHE_PRUNE_WAIT_MS)
    const webCachePruned = pruneWebCache();
    let handle: ServerHandle;
    try {
      handle = await launchServer();
    } catch (error) {
      return fatal(error instanceof Error ? error.message : String(error));
    }
    server = handle;
    if (process.platform === "darwin") {
      trayController = createTrayController({
        iconPath: trayIconPath,
        stateFile: join(app.getPath("userData"), "tray-state.json"),
        getServer: () => server,
        openApp: openMainWindow,
        openUsage: () => runCommand("usage"),
        openSettings: () => runCommand("settings"),
        onStateChange: () => {
          installMenu();
          syncTrayStateToPage();
        },
      });
      installMenu();
    }
    // 服务端意外退出:没有它界面什么也做不了,告诉用户再退出
    void handle.exited.then(({ code, signal }) => {
      log.write(quitting ? "info" : "error", `server exited (${signal ?? `code ${code}`})`);
      if (quitting) return;
      dialog.showErrorBox(
        messages().serverExitedTitle,
        messages().serverExitedBody(messages().exitReason(signal, code)),
      );
      app.exit(1);
    });
    await Promise.race([webCachePruned, sleep(WEB_CACHE_PRUNE_WAIT_MS)]);
    // 等的时候用户可能已经退出了
    if (quitting) return;
    createWindow(handle);

    app.on("activate", () => {
      // 正在退出(窗口已藏起、服务端在收尾)时不重建窗口
      if (quitting) return;
      if (window === null && server !== null) createWindow(server);
    });
  });

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// 退出前先让服务端优雅退出(收拾 agent 和终端),再真正退出
app.on("before-quit", (event) => {
  // app.exit() 不会触发窗口的 close 事件,所以退出前先把窗口状态写下来
  flushWindowState();
  trayController?.dispose();
  if (quitting || server === null) return;
  event.preventDefault();
  quitting = true;
  // 优雅退出要几秒(等 agent 会话和终端收尾),这期间连接已经断开,窗口还开着的话,
  // 网页会在顶部挂出"正在连接服务端…"的横幅。退出一开始就把窗口藏起来:
  // 界面立刻消失,剩下的等待在后台发生。用 hide 而不关窗口,避免触发 window-all-closed
  // (Windows 上会再次 app.quit(),绕过这里的优雅停止)。
  window?.hide();
  void server.stop().finally(() => app.exit(0));
});
