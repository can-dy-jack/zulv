const MAC_NOTIFICATION_SETTINGS =
  "x-apple.systempreferences:com.apple.Notifications-Settings.extension";
const WINDOWS_NOTIFICATION_SETTINGS = "ms-settings:notifications";

/**
 * 系统的通知设置页地址。只有桌面版(Electron)能打开:壳的 `setWindowOpenHandler` 认这两个固定地址,
 * 交给系统打开(见 apps/desktop/src/navigation.ts 的 `externalUrl`);浏览器里、Linux 上返回 null。
 */
export function systemNotificationSettingsUrl(userAgent = navigator.userAgent): string | null {
  if (!/Electron\//.test(userAgent)) return null;
  if (/Macintosh/.test(userAgent)) return MAC_NOTIFICATION_SETTINGS;
  if (/Windows/.test(userAgent)) return WINDOWS_NOTIFICATION_SETTINGS;
  return null;
}
