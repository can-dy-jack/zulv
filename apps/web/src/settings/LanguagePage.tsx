import { LOCALE_NAMES, SUPPORTED_LOCALES } from "@zulv/shared/i18n";
import { useMemo } from "react";
import {
  dateTimeController,
  localeController,
  useDateTimePreferences,
  useLocale,
  useTranslation,
  type DateStylePreference,
  type HourCyclePreference,
  type LocalePreference,
} from "../i18n/index.ts";
import { DATE_STYLES } from "../i18n/dateTimeController.ts";
import { createDateTimeFormatters } from "../i18n/format.ts";
import { Select } from "../ui/Select.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import { listTimeZones, systemTimeZone } from "./timeZones.ts";

/** 语言:默认跟随系统;也可以固定成某一种。语言名用各自的写法显示,不翻译。 */
function InterfaceLanguage() {
  const { t } = useTranslation();
  const { preference, locale } = useLocale();
  const options: ReadonlyArray<{ value: LocalePreference; label: string }> = [
    { value: "system", label: t("language.systemCurrent", { name: LOCALE_NAMES[locale] }) },
    ...SUPPORTED_LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value] })),
  ];
  return (
    <SettingsSection title={t("language.section")}>
      <SettingsRow
        title={t("language.title")}
        description={t("language.description")}
        control={
          <Select
            label={t("language.title")}
            value={preference}
            options={options}
            onChange={(value) => localeController.setPreference(value)}
          />
        }
      />
    </SettingsSection>
  );
}

/** 日期和时间:时区、12/24 小时制。默认都跟随系统/界面语言;选项里带当前时刻的示例。 */
function DateTimeSettings() {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const preferences = useDateTimePreferences();
  const system = systemTimeZone();

  const zones = useMemo(
    () => listTimeZones(new Date(), [preferences.timeZone]),
    [preferences.timeZone],
  );
  const timeZoneOptions = [
    { value: "system", label: t("language.dateTime.timeZone.systemCurrent", { name: system }) },
    ...zones,
  ];

  const now = new Date();
  const example = (hourCycle: HourCyclePreference) =>
    createDateTimeFormatters(locale, { ...preferences, hourCycle }).formatTime(now);
  const hourCycleOptions: ReadonlyArray<{ value: HourCyclePreference; label: string }> = [
    { value: "auto", label: t("language.dateTime.hourCycle.auto", { example: example("auto") }) },
    { value: "h12", label: t("language.dateTime.hourCycle.h12", { example: example("h12") }) },
    { value: "h23", label: t("language.dateTime.hourCycle.h23", { example: example("h23") }) },
  ];

  const dateStyleOptions: ReadonlyArray<{ value: DateStylePreference; label: string }> =
    DATE_STYLES.map((value) => ({
      value,
      label: t(`language.dateTime.dateStyle.${value}`, {
        example: createDateTimeFormatters(locale, { ...preferences, dateStyle: value }).formatDate(
          now,
        ),
      }),
    }));

  return (
    <SettingsSection title={t("language.dateTime.section")}>
      <SettingsRow
        title={t("language.dateTime.timeZone.title")}
        description={t("language.dateTime.timeZone.description")}
        control={
          <Select
            label={t("language.dateTime.timeZone.title")}
            value={preferences.timeZone}
            options={timeZoneOptions}
            onChange={(value) => dateTimeController.setTimeZone(value)}
          />
        }
      />
      <SettingsRow
        title={t("language.dateTime.dateStyle.title")}
        description={t("language.dateTime.dateStyle.description")}
        control={
          <Select
            label={t("language.dateTime.dateStyle.title")}
            value={preferences.dateStyle}
            options={dateStyleOptions}
            onChange={(value) => dateTimeController.setDateStyle(value)}
          />
        }
      />
      <SettingsRow
        title={t("language.dateTime.hourCycle.title")}
        description={t("language.dateTime.hourCycle.description")}
        control={
          <Select
            label={t("language.dateTime.hourCycle.title")}
            value={preferences.hourCycle}
            options={hourCycleOptions}
            onChange={(value) => dateTimeController.setHourCycle(value)}
          />
        }
      />
    </SettingsSection>
  );
}

export function LanguagePage() {
  return (
    <>
      <InterfaceLanguage />
      <DateTimeSettings />
    </>
  );
}
