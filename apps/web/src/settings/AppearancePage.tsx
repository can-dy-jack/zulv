import { Select } from "../ui/Select.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { ACCENT_PRESETS, themeController, useTheme, type ThemeMode } from "../theme/index.ts";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";

const MODES: ReadonlyArray<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

/** 外观:选择模式,以及浅色/深色各自使用哪个主题。 */
export function AppearancePage() {
  const { preference, themes } = useTheme();
  const slots = [
    { scheme: "light", label: "浅色主题", description: "外观为浅色(或系统是浅色)时使用" },
    { scheme: "dark", label: "深色主题", description: "外观为深色(或系统是深色)时使用" },
  ] as const;
  return (
    <>
      <SettingsSection title="主题">
        <SettingsRow
          title="外观模式"
          description="跟随系统会随系统的浅色/深色自动切换。"
          control={
            <div className={styles.segmented}>
              <SegmentedControl
                label="外观模式"
                value={preference.mode}
                options={MODES}
                onChange={(mode) => themeController.setMode(mode)}
              />
            </div>
          }
        />
        {slots.map(({ scheme, label, description }) => (
          <SettingsRow
            key={scheme}
            title={label}
            description={description}
            control={
              <Select
                label={label}
                value={preference[scheme]}
                options={themes
                  .filter((theme) => theme.colorScheme === scheme)
                  .map((theme) => ({ value: theme.id, label: theme.name }))}
                onChange={(id) => themeController.setTheme(scheme, id)}
              />
            }
          />
        ))}
      </SettingsSection>
      <SettingsSection title="强调色">
        <SettingsRow
          title="强调色"
          description="按钮、选中态、输入框聚焦等的颜色。默认跟随所选主题。"
          control={
            preference.accent !== null && (
              <button type="button" onClick={() => themeController.setAccent(null)}>
                恢复默认
              </button>
            )
          }
        >
          <AccentPicker />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

function AccentPicker() {
  const { preference, resolved } = useTheme();
  const current = preference.accent;
  return (
    <div className={styles.accent}>
      {ACCENT_PRESETS.map(({ name, color }) => (
        <button
          key={color}
          type="button"
          className={styles.swatch}
          style={{ background: color }}
          aria-label={name}
          title={name}
          aria-pressed={current === color}
          onClick={() => themeController.setAccent(color)}
        />
      ))}
      <label className={styles.custom} title="自定义颜色">
        <input
          type="color"
          aria-label="自定义强调色"
          value={current ?? resolved.tokens.accent}
          onChange={(event) => themeController.setAccent(event.target.value)}
        />
      </label>
    </div>
  );
}
