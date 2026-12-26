import {
  browserNotificationEnv,
  notificationSupport,
  requestNotificationPermission,
  type NotificationSupport,
} from "@zulv/notifications/permission";
import { NOTIFICATION_KINDS } from "@zulv/notifications/detector";
import { sendTestNotification } from "@zulv/notifications/notifier";
import { Bell } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { SettingsRow, SettingsSection } from "../settings/primitives.tsx";
import { Button } from "../ui/Button.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./NotificationsPage.module.css";
import { notificationPreferences, useNotificationPreferences } from "./preferences.ts";
import { systemNotificationSettingsUrl } from "./systemSettings.ts";

/** 系统通知权限的状态:用户可能在浏览器或系统设置里改了,回到窗口时重新读一次。 */
function useSupport() {
  const env = browserNotificationEnv();
  const [support, setSupport] = useState<NotificationSupport>(() => notificationSupport(env));
  useEffect(() => {
    const refresh = () => setSupport(notificationSupport(browserNotificationEnv()));
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  const request = async () => setSupport(await requestNotificationPermission(env));
  return { support, request };
}

/** 设置 → 通知:总开关和预览、事件、提示音、前台规则。偏好只存在这台设备上。 */
export function NotificationsPage() {
  const { t } = useTranslation();
  const preferences = useNotificationPreferences();
  const { support, request } = useSupport();

  const toggleEnabled = (enabled: boolean) => {
    notificationPreferences.setEnabled(enabled);
    if (enabled && support === "default") void request();
  };
  const systemSettingsUrl = systemNotificationSettingsUrl();
  const sendTest = () =>
    sendTestNotification(browserNotificationEnv(), preferences, {
      title: "zulv",
      body: t("notifications.test.body"),
    });

  return (
    <>
      <SettingsSection>
        <div className={styles.preview}>
          <div className={styles.banner} aria-hidden>
            <span className={styles.icon}>
              <Bell size={16} strokeWidth={1.75} />
            </span>
            <div className={styles.bannerText}>
              <div className={styles.bannerTitle}>zulv</div>
              <div className={styles.bannerBody}>{t("notifications.message.completed")}</div>
            </div>
          </div>
          <Button size="sm" disabled={support !== "granted"} onClick={sendTest}>
            {t("notifications.test.button")}
          </Button>
        </div>
        <SettingsRow
          title={t("notifications.enabled.title")}
          description={t("notifications.enabled.description")}
          control={
            <Switch
              checked={preferences.enabled}
              onCheckedChange={toggleEnabled}
              aria-label={t("notifications.enabled.title")}
            />
          }
        />
        {support !== "granted" && (
          <SettingsRow
            title={t("notifications.permission.title")}
            description={t(`notifications.permission.hint.${support}`)}
            control={
              support === "default" ? (
                <Button size="sm" onClick={() => void request()}>
                  {t("notifications.permission.enable")}
                </Button>
              ) : (
                <span>{t(`notifications.permission.state.${support}`)}</span>
              )
            }
          />
        )}
      </SettingsSection>
      <SettingsSection title={t("notifications.events.section")}>
        {NOTIFICATION_KINDS.map((kind) => (
          <SettingsRow
            key={kind}
            title={t(`notifications.events.${kind}`)}
            control={
              <Switch
                checked={preferences.events[kind]}
                disabled={!preferences.enabled}
                onCheckedChange={(on) => notificationPreferences.setEvent(kind, on)}
                aria-label={t(`notifications.events.${kind}`)}
              />
            }
          />
        ))}
      </SettingsSection>
      <SettingsSection title={t("notifications.behavior.section")}>
        <SettingsRow
          title={t("notifications.sound.title")}
          description={t("notifications.sound.description")}
          control={
            <Switch
              checked={preferences.sound}
              disabled={!preferences.enabled}
              onCheckedChange={(on) => notificationPreferences.setSound(on)}
              aria-label={t("notifications.sound.title")}
            />
          }
        />
        <SettingsRow
          title={t("notifications.onlyWhenUnfocused.title")}
          description={t("notifications.onlyWhenUnfocused.description")}
          control={
            <Switch
              checked={preferences.onlyWhenUnfocused}
              disabled={!preferences.enabled}
              onCheckedChange={(on) => notificationPreferences.setOnlyWhenUnfocused(on)}
              aria-label={t("notifications.onlyWhenUnfocused.title")}
            />
          }
        />
      </SettingsSection>
      <p className={styles.help}>
        <span>{t("notifications.system.description")}</span>
        {systemSettingsUrl !== null && (
          <Button size="sm" onClick={() => window.open(systemSettingsUrl)}>
            {t("notifications.system.open")}
          </Button>
        )}
      </p>
    </>
  );
}
