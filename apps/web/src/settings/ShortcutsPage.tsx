import {
  formatShortcut,
  isMacPlatform,
  SHORTCUTS,
  type ShortcutId,
} from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";

/** 浏览器标签页里(焦点在地址栏、工具栏或网页里)的快捷键,见 browser/browserKeys.ts。 */
const BROWSER_KEYS = [
  ["focus-address", "mod+l"],
  ["reload", "mod+r"],
  ["back", "mod+["],
  ["forward", "mod+]"],
] as const;

/** 快捷键一览(只读):和命令面板、全局监听共用 SHORTCUTS 这张表;另列浏览器标签页里的几个。 */
export function ShortcutsPage() {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  return (
    <>
      <SettingsSection title={t("shortcuts.title")}>
        {(Object.keys(SHORTCUTS) as ShortcutId[]).map((id) => (
          <SettingsRow
            key={id}
            title={t(`shortcuts.${id}`)}
            control={<kbd className={styles.kbd}>{formatShortcut(SHORTCUTS[id].keys, mac)}</kbd>}
          />
        ))}
      </SettingsSection>
      <SettingsSection title={t("shortcuts.browserTitle")}>
        {BROWSER_KEYS.map(([id, keys]) => (
          <SettingsRow
            key={id}
            title={t(`shortcuts.browser.${id}`)}
            control={<kbd className={styles.kbd}>{formatShortcut(keys, mac)}</kbd>}
          />
        ))}
      </SettingsSection>
    </>
  );
}
