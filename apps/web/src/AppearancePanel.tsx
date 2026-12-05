import { SegmentedControl } from "./ui/SegmentedControl.tsx";
import { themeController, useTheme, type ThemeMode } from "./theme/index.ts";

const MODES: ReadonlyArray<{ value: ThemeMode; label: string }> = [
  { value: "system", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

/** 外观:选择模式,以及浅色/深色各自使用哪个主题。 */
export function AppearancePanel() {
  const { preference, themes } = useTheme();
  const slots = [
    { scheme: "light", label: "浅色主题" },
    { scheme: "dark", label: "深色主题" },
  ] as const;
  return (
    <section className="appearance-panel">
      <SegmentedControl
        label="外观模式"
        value={preference.mode}
        options={MODES}
        onChange={(mode) => themeController.setMode(mode)}
      />
      {slots.map(({ scheme, label }) => (
        <label key={scheme} className="appearance-row">
          <span>{label}</span>
          <select
            value={preference[scheme]}
            onChange={(event) => themeController.setTheme(scheme, event.target.value)}
          >
            {themes
              .filter((theme) => theme.colorScheme === scheme)
              .map((theme) => (
                <option key={theme.id} value={theme.id}>
                  {theme.name}
                </option>
              ))}
          </select>
        </label>
      ))}
    </section>
  );
}
