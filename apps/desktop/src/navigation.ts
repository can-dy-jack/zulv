/** 窗口只允许停留在服务端的来源上。 */
export function isSameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}

/** 要交给系统浏览器打开的外部链接:只有 http(s);其他协议(file:、javascript: 等)一律不打开。 */
export function externalUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}
