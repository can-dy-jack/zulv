import { formatShortcut, isMacPlatform, SHORTCUTS } from "../commands/shortcuts.ts";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";

/** 快捷键一览(只读):和命令面板、全局监听共用 SHORTCUTS 这张表。 */
export function ShortcutsPage() {
  const mac = isMacPlatform();
  return (
    <SettingsSection title="快捷键">
      {Object.values(SHORTCUTS).map((shortcut) => (
        <SettingsRow
          key={shortcut.keys}
          title={shortcut.title}
          control={<kbd className={styles.kbd}>{formatShortcut(shortcut.keys, mac)}</kbd>}
        />
      ))}
    </SettingsSection>
  );
}
