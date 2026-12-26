import { LOCALE_NAMES, SUPPORTED_LOCALES } from "@zulv/shared/i18n";
import { ChevronDown } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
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
import { PickerList, type PickerItem } from "../ui/PickerList.tsx";
import { Popover } from "../ui/Popover.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Select } from "../ui/Select.tsx";
import styles from "./LanguagePage.module.css";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import { listTimeZones, systemTimeZone, timeZoneOffset } from "./timeZones.ts";

/** 语言:默认跟随系统;也可以固定成某一种。语言名用各自的写法显示,不翻译。 */
function InterfaceLanguage() {
  const { t } = useTranslation();
  const { preference } = useLocale();
  const options: ReadonlyArray<{ value: LocalePreference; label: string }> = [
    { value: "system", label: t("language.system") },
    ...SUPPORTED_LOCALES.map((value) => ({ value, label: LOCALE_NAMES[value] })),
  ];
  return (
    <SettingsSection title={t("language.section")}>
      <SettingsRow
        title={t("language.title")}
        description={t("language.description")}
        control={
          <SegmentedControl<LocalePreference>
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

/** 当前时间,按分钟更新。 */
function useCurrentMinute(): Date {
  const read = () => Math.floor(Date.now() / 60_000) * 60_000;
  const [minute, setMinute] = useState(read);
  useEffect(() => {
    // 值没变时 React 不会重新渲染
    const timer = setInterval(() => setMinute(read()), 1000);
    return () => clearInterval(timer);
  }, []);
  return new Date(minute);
}

/** 时区有几百个,用带搜索的列表选。 */
function TimeZonePicker({ value, now }: { readonly value: string; readonly now: Date }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  // 只在打开时算:每个时区都要查一次偏移
  const zones = useMemo(() => (open ? listTimeZones(new Date(), [value]) : []), [open, value]);
  const pick = (next: string) => {
    dateTimeController.setTimeZone(next);
    setOpen(false);
  };
  const items: PickerItem[] = [
    {
      id: "system",
      label: t("language.system"),
      detail: systemTimeZone(),
      selected: value === "system",
      onSelect: () => pick("system"),
    },
    ...zones.map((zone) => ({
      id: zone.value,
      // 下划线换成空格,搜 "new york" 也能找到
      label: zone.value.replaceAll("_", " "),
      detail: timeZoneOffset(zone.value, now),
      selected: value === zone.value,
      onSelect: () => pick(zone.value),
    })),
  ];

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <button
          type="button"
          className={styles.zoneTrigger}
          aria-label={t("language.dateTime.timeZone.title")}
        >
          <span>{value === "system" ? t("language.system") : value}</span>
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
        </button>
      }
    >
      <PickerList
        items={items}
        placeholder={t("language.dateTime.timeZone.search")}
        emptyText={t("language.dateTime.timeZone.empty")}
      />
    </Popover>
  );
}

/** 日期和时间:时区、日期样式、12/24 小时制。默认都跟随系统/界面语言;顶部预览当前效果。 */
function DateTimeSettings() {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const preferences = useDateTimePreferences();
  const now = useCurrentMinute();
  const format = createDateTimeFormatters(locale, preferences);
  const zone = preferences.timeZone === "system" ? systemTimeZone() : preferences.timeZone;

  const hourCycleOptions: ReadonlyArray<{ value: HourCyclePreference; label: string }> = [
    { value: "auto", label: t("language.dateTime.hourCycle.auto") },
    { value: "h12", label: t("language.dateTime.hourCycle.h12") },
    { value: "h23", label: t("language.dateTime.hourCycle.h23") },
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
      <div className={styles.preview}>
        <div className={styles.clock}>
          <span className={styles.time}>{format.formatTime(now)}</span>
          <span className={styles.date}>{format.formatDate(now)}</span>
        </div>
        <span className={styles.zone}>
          {zone} · {timeZoneOffset(zone, now)}
        </span>
      </div>
      <SettingsRow
        title={t("language.dateTime.timeZone.title")}
        control={<TimeZonePicker value={preferences.timeZone} now={now} />}
      />
      <SettingsRow
        title={t("language.dateTime.dateStyle.title")}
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
        control={
          <SegmentedControl<HourCyclePreference>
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
