import { FALLBACK_LOCALE, type Locale } from "@zulv/shared/i18n";

/**
 * 主进程的文案(启动失败、服务端退出的对话框、应用菜单)。启动时网页还没加载,读不到网页里存的语言偏好,
 * 所以先跟随系统语言(main.ts 在 ready 后用 `app.getPreferredSystemLanguages()` 设置);
 * 网页加载后再改用网页的 `<html lang>`,菜单随之重建(见 main.ts 的 syncLocaleFromPage)。
 * 文案不多,不值得引入 i18next:一个类型化的字典,三种语言必须字段一致。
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
  readonly menu: MenuMessages;
  readonly browser: BrowserMessages;
  readonly tray: TrayMessages;
}

/** 菜单栏图标（Tray）的悬停提示和右键菜单（tray.ts）。 */
export interface TrayMessages {
  readonly tooltip: string;
  readonly openApp: string;
  readonly openUsage: string;
  readonly hideIcon: string;
}

/** 内置浏览器(网页里的 `<webview>`)的右键菜单和"清除浏览数据"的确认框(browserGuest.ts、main.ts)。 */
export interface BrowserMessages {
  readonly back: string;
  readonly forward: string;
  readonly reload: string;
  readonly undo: string;
  readonly redo: string;
  readonly cut: string;
  readonly copy: string;
  readonly paste: string;
  readonly selectAll: string;
  readonly copyLink: string;
  readonly openLinkExternally: string;
  readonly copyPageUrl: string;
  readonly openPageExternally: string;
  readonly inspect: string;
  readonly clearDataTitle: string;
  readonly clearDataDetail: string;
  readonly clearDataConfirm: string;
  readonly cancel: string;
}

/** 应用菜单(menu.ts)。带 Electron role 的项也要写 label:role 自带的文案只有英文。 */
export interface MenuMessages {
  readonly about: (app: string) => string;
  readonly settings: string;
  readonly services: string;
  readonly hide: (app: string) => string;
  readonly hideOthers: string;
  readonly showAll: string;
  readonly quit: (app: string) => string;
  readonly file: string;
  readonly newThread: string;
  readonly newWorktreeThread: string;
  readonly addProject: string;
  readonly closeWindow: string;
  readonly edit: string;
  readonly undo: string;
  readonly redo: string;
  readonly cut: string;
  readonly copy: string;
  readonly paste: string;
  readonly pasteAndMatchStyle: string;
  readonly delete: string;
  readonly selectAll: string;
  readonly findInThread: string;
  readonly speech: string;
  readonly startSpeaking: string;
  readonly stopSpeaking: string;
  readonly view: string;
  readonly commandPalette: string;
  readonly toggleSidebar: string;
  readonly toggleTerminal: string;
  readonly toggleRightPanel: string;
  readonly openInEditor: string;
  readonly focusComposer: string;
  readonly toggleModelPicker: string;
  readonly togglePlanMode: string;
  readonly togglePromptLibrary: string;
  readonly back: string;
  readonly forward: string;
  readonly reload: string;
  readonly forceReload: string;
  readonly toggleDevTools: string;
  readonly actualSize: string;
  readonly zoomIn: string;
  readonly zoomOut: string;
  readonly toggleFullScreen: string;
  readonly window: string;
  readonly minimize: string;
  readonly zoom: string;
  readonly bringAllToFront: string;
  readonly help: string;
  readonly openLogs: string;
  readonly clearBrowserData: string;
  readonly showMenuBarIcon: string;
}

const zhCN: Messages = {
  startFailedTitle: "zulv 无法启动",
  serverEntryMissing: (path) => `找不到服务端入口：${path}`,
  webNotBuilt: (path) => `还没有构建网页：${path}\n请先运行 vp run --filter @zulv/web build`,
  serverExitedTitle: "zulv 服务端已退出",
  serverExitedBody: (reason) => `服务端意外退出了（${reason}），应用将关闭。`,
  exitReason: (signal, code) => signal ?? `退出码 ${code}`,
  invalidPort: (raw) => `ZULV_DESKTOP_PORT 不是有效的端口：${raw}`,
  portInUse: (port) =>
    `端口 ${port} 被占用了（可能是另一个 zulv，或别的程序）。\n关掉占用它的程序，或设置环境变量 ZULV_DESKTOP_PORT 换一个端口后再启动。`,
  serverNotReady: (seconds) => `服务端 ${seconds} 秒内没有就绪。`,
  spawnFailed: (message) => `无法启动服务端：${message}`,
  exitedBeforeReady: (reason) => `服务端在就绪前退出了（${reason}）。`,
  menu: {
    about: (app) => `关于 ${app}`,
    settings: "设置…",
    services: "服务",
    hide: (app) => `隐藏 ${app}`,
    hideOthers: "隐藏其他",
    showAll: "全部显示",
    quit: (app) => `退出 ${app}`,
    file: "文件",
    newThread: "新对话…",
    newWorktreeThread: "新 worktree 对话",
    addProject: "添加项目…",
    closeWindow: "关闭窗口",
    edit: "编辑",
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "拷贝",
    paste: "粘贴",
    pasteAndMatchStyle: "粘贴为纯文本",
    delete: "删除",
    selectAll: "全选",
    findInThread: "在对话中查找",
    speech: "语音",
    startSpeaking: "开始朗读",
    stopSpeaking: "停止朗读",
    view: "视图",
    commandPalette: "命令面板…",
    toggleSidebar: "收起/展开侧栏",
    toggleTerminal: "打开/隐藏终端",
    toggleRightPanel: "打开/隐藏右侧面板",
    openInEditor: "在编辑器中打开",
    focusComposer: "聚焦输入框",
    toggleModelPicker: "切换 Provider 和模型",
    togglePlanMode: "开启/关闭计划模式",
    togglePromptLibrary: "打开/关闭提示词词库",
    back: "后退",
    forward: "前进",
    reload: "重新加载",
    forceReload: "强制重新加载",
    toggleDevTools: "开发者工具",
    actualSize: "实际大小",
    zoomIn: "放大",
    zoomOut: "缩小",
    toggleFullScreen: "切换全屏",
    window: "窗口",
    minimize: "最小化",
    zoom: "缩放",
    bringAllToFront: "前置全部窗口",
    help: "帮助",
    openLogs: "打开日志目录",
    clearBrowserData: "清除内置浏览器数据…",
    showMenuBarIcon: "显示菜单栏图标",
  },
  tray: {
    tooltip: "zulv — Agent 余额",
    openApp: "打开 zulv",
    openUsage: "查看全部余额…",
    hideIcon: "隐藏菜单栏图标",
  },
  browser: {
    back: "后退",
    forward: "前进",
    reload: "重新加载",
    undo: "撤销",
    redo: "重做",
    cut: "剪切",
    copy: "拷贝",
    paste: "粘贴",
    selectAll: "全选",
    copyLink: "拷贝链接地址",
    openLinkExternally: "在系统浏览器中打开链接",
    copyPageUrl: "拷贝页面地址",
    openPageExternally: "在系统浏览器中打开页面",
    inspect: "检查元素",
    clearDataTitle: "清除内置浏览器数据？",
    clearDataDetail:
      "会删除内置浏览器里所有网站的 Cookie、登录状态、本地存储和缓存（所有线程共用这一份）。zulv 自己的设置不受影响。",
    clearDataConfirm: "清除",
    cancel: "取消",
  },
};

const zhTW: Messages = {
  startFailedTitle: "zulv 無法啟動",
  serverEntryMissing: (path) => `找不到服務端入口：${path}`,
  webNotBuilt: (path) => `尚未建置網頁：${path}\n請先執行 vp run --filter @zulv/web build`,
  serverExitedTitle: "zulv 服務端已結束",
  serverExitedBody: (reason) => `服務端意外結束了（${reason}），應用程式將關閉。`,
  exitReason: (signal, code) => signal ?? `結束碼 ${code}`,
  invalidPort: (raw) => `ZULV_DESKTOP_PORT 不是有效的連接埠：${raw}`,
  portInUse: (port) =>
    `連接埠 ${port} 已被佔用（可能是另一個 zulv，或其他程式）。\n請關閉佔用它的程式，或設定環境變數 ZULV_DESKTOP_PORT 換一個連接埠後再啟動。`,
  serverNotReady: (seconds) => `服務端在 ${seconds} 秒內沒有就緒。`,
  spawnFailed: (message) => `無法啟動服務端：${message}`,
  exitedBeforeReady: (reason) => `服務端在就緒前結束了（${reason}）。`,
  menu: {
    about: (app) => `關於 ${app}`,
    settings: "設定…",
    services: "服務",
    hide: (app) => `隱藏 ${app}`,
    hideOthers: "隱藏其他",
    showAll: "顯示全部",
    quit: (app) => `結束 ${app}`,
    file: "檔案",
    newThread: "新對話…",
    newWorktreeThread: "新 worktree 對話",
    addProject: "加入專案…",
    closeWindow: "關閉視窗",
    edit: "編輯",
    undo: "還原",
    redo: "重做",
    cut: "剪下",
    copy: "拷貝",
    paste: "貼上",
    pasteAndMatchStyle: "貼上為純文字",
    delete: "刪除",
    selectAll: "全選",
    findInThread: "在對話中尋找",
    speech: "語音",
    startSpeaking: "開始朗讀",
    stopSpeaking: "停止朗讀",
    view: "顯示方式",
    commandPalette: "命令面板…",
    toggleSidebar: "收合/展開側欄",
    toggleTerminal: "開啟/隱藏終端機",
    toggleRightPanel: "開啟/隱藏右側面板",
    openInEditor: "在編輯器中開啟",
    focusComposer: "聚焦輸入框",
    toggleModelPicker: "切換 Provider 與模型",
    togglePlanMode: "開啟/關閉計畫模式",
    togglePromptLibrary: "開啟/關閉提示詞詞庫",
    back: "上一頁",
    forward: "下一頁",
    reload: "重新載入",
    forceReload: "強制重新載入",
    toggleDevTools: "開發者工具",
    actualSize: "實際大小",
    zoomIn: "放大",
    zoomOut: "縮小",
    toggleFullScreen: "切換全螢幕",
    window: "視窗",
    minimize: "縮到最小",
    zoom: "縮放",
    bringAllToFront: "將此程式所有視窗移至最前",
    help: "輔助說明",
    openLogs: "開啟日誌資料夾",
    clearBrowserData: "清除內建瀏覽器資料…",
    showMenuBarIcon: "顯示選單列圖示",
  },
  tray: {
    tooltip: "zulv — Agent 餘額",
    openApp: "開啟 zulv",
    openUsage: "檢視全部餘額…",
    hideIcon: "隱藏選單列圖示",
  },
  browser: {
    back: "上一頁",
    forward: "下一頁",
    reload: "重新載入",
    undo: "還原",
    redo: "重做",
    cut: "剪下",
    copy: "拷貝",
    paste: "貼上",
    selectAll: "全選",
    copyLink: "拷貝連結位址",
    openLinkExternally: "在系統瀏覽器中開啟連結",
    copyPageUrl: "拷貝頁面位址",
    openPageExternally: "在系統瀏覽器中開啟頁面",
    inspect: "檢查元素",
    clearDataTitle: "清除內建瀏覽器資料？",
    clearDataDetail:
      "會刪除內建瀏覽器中所有網站的 Cookie、登入狀態、本機儲存空間和快取（所有對話共用這一份）。zulv 自己的設定不受影響。",
    clearDataConfirm: "清除",
    cancel: "取消",
  },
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
  menu: {
    about: (app) => `About ${app}`,
    settings: "Settings…",
    services: "Services",
    hide: (app) => `Hide ${app}`,
    hideOthers: "Hide Others",
    showAll: "Show All",
    quit: (app) => `Quit ${app}`,
    file: "File",
    newThread: "New Conversation…",
    newWorktreeThread: "New Worktree Conversation",
    addProject: "Add Project…",
    closeWindow: "Close Window",
    edit: "Edit",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    pasteAndMatchStyle: "Paste as Plain Text",
    delete: "Delete",
    selectAll: "Select All",
    findInThread: "Find in Thread",
    speech: "Speech",
    startSpeaking: "Start Speaking",
    stopSpeaking: "Stop Speaking",
    view: "View",
    commandPalette: "Command Palette…",
    toggleSidebar: "Toggle Sidebar",
    toggleTerminal: "Toggle Terminal",
    toggleRightPanel: "Toggle Right Panel",
    openInEditor: "Open in Editor",
    focusComposer: "Focus Composer",
    toggleModelPicker: "Switch Provider and Model",
    togglePlanMode: "Turn Plan Mode On/Off",
    togglePromptLibrary: "Toggle Prompt Library",
    back: "Back",
    forward: "Forward",
    reload: "Reload",
    forceReload: "Force Reload",
    toggleDevTools: "Developer Tools",
    actualSize: "Actual Size",
    zoomIn: "Zoom In",
    zoomOut: "Zoom Out",
    toggleFullScreen: "Toggle Full Screen",
    window: "Window",
    minimize: "Minimize",
    zoom: "Zoom",
    bringAllToFront: "Bring All to Front",
    help: "Help",
    openLogs: "Open Logs Folder",
    clearBrowserData: "Clear Built-in Browser Data…",
    showMenuBarIcon: "Show Menu Bar Icon",
  },
  tray: {
    tooltip: "zulv — Agent Quotas",
    openApp: "Open zulv",
    openUsage: "View All Quotas…",
    hideIcon: "Hide Menu Bar Icon",
  },
  browser: {
    back: "Back",
    forward: "Forward",
    reload: "Reload",
    undo: "Undo",
    redo: "Redo",
    cut: "Cut",
    copy: "Copy",
    paste: "Paste",
    selectAll: "Select All",
    copyLink: "Copy Link Address",
    openLinkExternally: "Open Link in System Browser",
    copyPageUrl: "Copy Page Address",
    openPageExternally: "Open Page in System Browser",
    inspect: "Inspect Element",
    clearDataTitle: "Clear built-in browser data?",
    clearDataDetail:
      "This deletes cookies, sign-ins, local storage and cache for every site in the built-in browser (shared by all threads). zulv’s own settings are not affected.",
    clearDataConfirm: "Clear",
    cancel: "Cancel",
  },
};

const DICTIONARIES: Record<Locale, Messages> = { "zh-CN": zhCN, "zh-TW": zhTW, en };

let current: Locale = FALLBACK_LOCALE;

export const setLocale = (locale: Locale): void => {
  current = locale;
};

export const getLocale = (): Locale => current;

export const messages = (): Messages => DICTIONARIES[current];
