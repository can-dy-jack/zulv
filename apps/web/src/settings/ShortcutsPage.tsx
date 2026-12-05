import {
  formatShortcut,
  isMacPlatform,
  SHORTCUTS,
  type ShortcutId,
} from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";

/** 快捷键一览(只读):和命令面板、全局监听共用 SHORTCUTS 这张表。 */
export function ShortcutsPage() {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  return (
    <SettingsSection title={t("shortcuts.title")}>
      {(Object.keys(SHORTCUTS) as ShortcutId[]).map((id) => (
        <SettingsRow
          key={id}
          title={t(`shortcuts.${id}`)}
          control={<kbd className={styles.kbd}>{formatShortcut(SHORTCUTS[id].keys, mac)}</kbd>}
        />
      ))}
    </SettingsSection>
  );
}
