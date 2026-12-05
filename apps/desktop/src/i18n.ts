import { FALLBACK_LOCALE, type Locale } from "@zulv/shared/i18n";

/**
 * 主进程的文案(启动失败、服务端退出的对话框等)。网页还没加载,读不到网页里存的语言偏好,
 * 所以这里始终跟随系统语言(main.ts 在 ready 后用 `app.getPreferredSystemLanguages()` 设置)。
 * 只有寥寥几条,不值得引入 i18next:一个类型化的字典,三种语言必须字段一致。
 */
export interface Messages {
  readonly startFailedTitle: string;
  readonly serverEntryMissing: (path: string) => string;
  readonly webNotBuilt: (path: string) => string;
  readonly serverExitedTitle: string;
  readonly serverExitedBody: (reason: string) => string;
  readonly exitReason: (signal: string | null, code: number | null) => string;
  readonly invalidPort: (raw: string) => string;
  readonly portInUse: (port: number) => string;
  readonly serverNotReady: (seconds: number) => string;
  readonly spawnFailed: (message: string) => string;
  readonly exitedBeforeReady: (reason: string) => string;
}

const zhCN: Messages = {
  startFailedTitle: "zulv 无法启动",
  serverEntryMissing: (path) => `找不到服务端入口:${path}`,
  webNotBuilt: (path) => `还没有构建网页:${path}\n请先运行 vp run --filter @zulv/web build`,
  serverExitedTitle: "zulv 服务端已退出",
  serverExitedBody: (reason) => `服务端意外退出了(${reason}),应用将关闭。`,
  exitReason: (signal, code) => signal ?? `退出码 ${code}`,
  invalidPort: (raw) => `ZULV_DESKTOP_PORT 不是有效的端口:${raw}`,
  portInUse: (port) =>
    `端口 ${port} 被占用了(可能是另一个 zulv,或别的程序)。\n关掉占用它的程序,或设置环境变量 ZULV_DESKTOP_PORT 换一个端口后再启动。`,
  serverNotReady: (seconds) => `服务端 ${seconds} 秒内没有就绪。`,
  spawnFailed: (message) => `无法启动服务端:${message}`,
  exitedBeforeReady: (reason) => `服务端在就绪前退出了(${reason})。`,
};

const zhTW: Messages = {
  startFailedTitle: "zulv 無法啟動",
  serverEntryMissing: (path) => `找不到服務端入口:${path}`,
  webNotBuilt: (path) => `尚未建置網頁:${path}\n請先執行 vp run --filter @zulv/web build`,
  serverExitedTitle: "zulv 服務端已結束",
  serverExitedBody: (reason) => `服務端意外結束了(${reason}),應用程式將關閉。`,
  exitReason: (signal, code) => signal ?? `結束碼 ${code}`,
  invalidPort: (raw) => `ZULV_DESKTOP_PORT 不是有效的連接埠:${raw}`,
  portInUse: (port) =>
    `連接埠 ${port} 已被佔用(可能是另一個 zulv,或其他程式)。\n請關閉佔用它的程式,或設定環境變數 ZULV_DESKTOP_PORT 換一個連接埠後再啟動。`,
  serverNotReady: (seconds) => `服務端在 ${seconds} 秒內沒有就緒。`,
  spawnFailed: (message) => `無法啟動服務端:${message}`,
  exitedBeforeReady: (reason) => `服務端在就緒前結束了(${reason})。`,
};

const en: Messages = {
  startFailedTitle: "zulv failed to start",
  serverEntryMissing: (path) => `Server entry not found: ${path}`,
  webNotBuilt: (path) =>
    `The web app has not been built: ${path}\nRun vp run --filter @zulv/web build first.`,
  serverExitedTitle: "The zulv server has exited",
  serverExitedBody: (reason) => `The server exited unexpectedly (${reason}); the app will close.`,
  exitReason: (signal, code) => signal ?? `exit code ${code}`,
  invalidPort: (raw) => `ZULV_DESKTOP_PORT is not a valid port: ${raw}`,
  portInUse: (port) =>
    `Port ${port} is already in use (maybe another zulv, or another program).\nClose whatever is using it, or set the ZULV_DESKTOP_PORT environment variable to a different port and start again.`,
  serverNotReady: (seconds) => `The server was not ready within ${seconds} seconds.`,
  spawnFailed: (message) => `Could not start the server: ${message}`,
  exitedBeforeReady: (reason) => `The server exited before it was ready (${reason}).`,
};

const DICTIONARIES: Record<Locale, Messages> = { "zh-CN": zhCN, "zh-TW": zhTW, en };

let current: Locale = FALLBACK_LOCALE;

export const setLocale = (locale: Locale): void => {
  current = locale;
};

export const messages = (): Messages => DICTIONARIES[current];
