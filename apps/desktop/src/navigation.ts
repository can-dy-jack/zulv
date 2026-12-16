/** 窗口只允许停留在服务端的来源上。 */
export function isSameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** 网页可以请求打开的系统设置页(整条地址原样匹配):系统通知设置(macOS、Windows)。 */
const SYSTEM_SETTINGS_URLS: ReadonlySet<string> = new Set([
  "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
  "ms-settings:notifications",
]);

/** 要交给系统打开的外部链接:http(s) 交给浏览器,另外只有上面那几个固定的系统设置地址;其他协议(file:、javascript: 等)一律不打开。 */
export function externalUrl(url: string): string | null {
  if (SYSTEM_SETTINGS_URLS.has(url)) return url;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * 内置浏览器(`<webview>`)里允许停留的地址:http(s) 和空白页。
 * `file:`、`javascript:`、`data:`、自定义协议一律拒绝,免得网页借此读本机文件或拉起别的程序。
 */
export function guestNavigationAllowed(url: string): boolean {
  if (url === "about:blank") return true;
  try {
    const { protocol } = new URL(url);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}
