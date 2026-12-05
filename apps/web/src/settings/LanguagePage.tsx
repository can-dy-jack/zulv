import { LOCALE_NAMES, SUPPORTED_LOCALES } from "@zulv/shared/i18n";
import {
  localeController,
  useLocale,
  useTranslation,
  type LocalePreference,
} from "../i18n/index.ts";
import { Select } from "../ui/Select.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

/** 语言:默认跟随系统;也可以固定成某一种。语言名用各自的写法显示,不翻译。 */
export function LanguagePage() {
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
