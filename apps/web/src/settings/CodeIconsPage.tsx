import { useTranslation } from "../i18n/index.ts";
import { LanguageIcon } from "../icons/LanguageIcon.tsx";
import { LANGUAGE_ICONS } from "../icons/languageIcons.ts";
import styles from "./CodeIconsPage.module.css";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

/** 代码语言图标预览:只在服务端开放诊断时出现(dev,或 ZULV_DIAGNOSTICS=1)。 */
export function CodeIconsPage() {
  const { t } = useTranslation();
  return (
    <SettingsSection title={t("codeIcons.title")}>
      <SettingsRow
        title={t("codeIcons.count", { count: LANGUAGE_ICONS.length })}
        description={t("codeIcons.description")}
      >
        <ul className={styles.grid}>
          {LANGUAGE_ICONS.map((language) => (
            <li key={language.key} className={styles.item} data-icon={language.key}>
              <span className={styles.preview}>
                <LanguageIcon language={language.key} size="lg" />
              </span>
              <span className={styles.text}>
                <span className={styles.key}>{language.key}</span>
                {/* 别名一个个排,放不下就换行:不截断,也不会在 `c++` 中间断 */}
                <span className={styles.aliases}>
                  {language.names.map((name) => (
                    <span key={name} className={styles.alias}>
                      {name}
                    </span>
                  ))}
                </span>
              </span>
              {language.mono === true && <span className={styles.tag}>{t("codeIcons.mono")}</span>}
            </li>
          ))}
        </ul>
      </SettingsRow>
    </SettingsSection>
  );
}
