import { useEffect, useState } from "react";
import { useServerInfo } from "../hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../runtime.ts";
import { Select } from "../ui/Select.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

const PRESET_DAYS = [0, 1, 3, 7, 14, 30, 90];

/** 对话(只有 admin 看得到):自动收纳的天数。 */
export function ThreadsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const [days, setDays] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    connection.request("getServerSettings").then(
      (settings) => setDays(settings.autoSettleDays),
      (reason: unknown) => setError(errorText(reason)),
    );
  }, []);
  if (info === null || !info.scopes.includes("admin")) return null;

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
