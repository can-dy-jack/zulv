import { useEffect, useState } from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useServerInfo } from "../hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../runtime.ts";
import { DEFAULT_SEND_KEY, SEND_KEYS, setSendKey, useSendKey, type SendKey } from "../sendKey.ts";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

const PRESET_DAYS = [0, 1, 3, 7, 14, 30, 90];

/** 对话:输入框的发送键(本机偏好,人人可改),以及自动收纳的天数(只有 admin 看得到)。 */
export function ThreadsPage() {
  const info = useServerInfo();
  return (
    <>
      <SendKeySection />
      {info !== null && info.scopes.includes("admin") && <AutoSettleSection />}
    </>
  );
}

function SendKeySection() {
  const { t } = useTranslation();
  const sendKey = useSendKey();
  const mod = isMacPlatform() ? "⌘" : "Ctrl";
  const labels: Record<SendKey, string> = {
    enter: t("sendKey.enter"),
    "mod-enter-multiline": t("sendKey.modEnterMultiline", { mod }),
    "mod-enter": t("sendKey.modEnter", { mod }),
  };
  return (
    <SettingsSection title={t("sendKey.section")}>
      <SettingsRow
        title={t("sendKey.title")}
        description={t("sendKey.description")}
        control={
          <>
            {sendKey !== DEFAULT_SEND_KEY && (
              <Button size="sm" onClick={() => setSendKey(DEFAULT_SEND_KEY)}>
                {t("sendKey.restoreDefault")}
              </Button>
            )}
            <Select
              label={t("sendKey.title")}
              value={sendKey}
              options={SEND_KEYS.map((value) => ({ value, label: labels[value] }))}
              onChange={(value) => setSendKey(value as SendKey)}
            />
          </>
        }
      />
    </SettingsSection>
  );
}

function AutoSettleSection() {
  const { t } = useTranslation();
  const [days, setDays] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    connection.request("getServerSettings").then(
      (settings) => setDays(settings.autoSettleDays),
      (reason: unknown) => setError(errorText(reason)),
    );
  }, []);
  const save = async (value: string) => {
    setError(null);
    try {
      const settings = await connection.request("updateServerSettings", {
        autoSettleDays: Number(value),
      });
      setDays(settings.autoSettleDays);
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  const label = (value: number) =>
    value === 0 ? t("threadSettings.off") : t("threadSettings.days", { count: value });
  const choices =
    days === null || PRESET_DAYS.includes(days) ? PRESET_DAYS : [...PRESET_DAYS, days];

  return (
    <SettingsSection>
      <SettingsRow
        title={t("threadSettings.autoSettle")}
        description={t("threadSettings.autoSettleHint")}
        control={
          days !== null && (
            <Select
              label={t("threadSettings.autoSettle")}
              value={String(days)}
              options={choices.map((value) => ({ value: String(value), label: label(value) }))}
              onChange={(value) => void save(value)}
            />
          )
        }
      />
      {error !== null && <div className="form-error">{error}</div>}
    </SettingsSection>
  );
}
