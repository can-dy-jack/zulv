import { useTranslation } from "../i18n/index.ts";
import { markdownPrefsController, useMarkdownPrefs } from "../markdown/markdownPrefs.ts";
import {
  bubbleStyleController,
  DEFAULT_BUBBLE_STYLE,
  useBubbleStyle,
} from "../thread/bubbleStyle.ts";
import { Select } from "../ui/Select.tsx";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import {
  ACCENT_PRESETS,
  FONT_SIZE_STEPS,
  fontController,
  themeController,
  useFonts,
  useTheme,
  type FontSizeStep,
  type ThemeMode,
} from "../theme/index.ts";
import { BubbleStylePicker } from "./BubbleStylePicker.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";

const MODES: ReadonlyArray<ThemeMode> = ["system", "light", "dark"];

/** 外观:选择模式,以及浅色/深色各自使用哪个主题。 */
export function AppearancePage() {
  const { t } = useTranslation();
  const { preference, resolved, themes } = useTheme();
  const slots = [
    {
      scheme: "light",
      label: t("appearance.lightTheme"),
      description: t("appearance.lightThemeDescription"),
    },
    {
      scheme: "dark",
      label: t("appearance.darkTheme"),
      description: t("appearance.darkThemeDescription"),
    },
  ] as const;
  return (
    <>
      <SettingsSection title={t("appearance.themeSection")}>
        <SettingsRow
          title={t("appearance.mode")}
          description={t("appearance.modeDescription")}
          control={
            <div className={styles.segmented}>
              <SegmentedControl
                label={t("appearance.mode")}
                value={preference.mode}
                options={MODES.map((value) => ({ value, label: t(`appearance.modes.${value}`) }))}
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
      <SettingsSection title={t("appearance.accentSection")}>
        <SettingsRow
          title={t("appearance.accent")}
          description={t("appearance.accentDescription")}
          control={
            preference.accents[resolved.id] !== undefined && (
              <Button size="sm" onClick={() => themeController.setAccent(null)}>
                {t("appearance.restoreDefault")}
              </Button>
            )
          }
        >
          <AccentPicker />
        </SettingsRow>
      </SettingsSection>
      <BubbleSection />
      <FontsSection />
      <MarkdownSection />
    </>
  );
}

/** 对话里的用户消息气泡样式选择。 */
function BubbleSection() {
  const { t } = useTranslation();
  const style = useBubbleStyle();
  return (
    <SettingsSection title={t("appearance.bubbleSection")}>
      <SettingsRow
        title={t("appearance.bubbleStyle")}
        description={t("appearance.bubbleStyleDescription")}
        control={
          style !== DEFAULT_BUBBLE_STYLE && (
            <Button size="sm" onClick={() => bubbleStyleController.setStyle(DEFAULT_BUBBLE_STYLE)}>
              {t("appearance.restoreDefault")}
            </Button>
          )
        }
      >
        <BubbleStylePicker />
      </SettingsRow>
    </SettingsSection>
  );
}

/** Markdown 渲染偏好(目前只有代码块行号开关)。 */
function MarkdownSection() {
  const { t } = useTranslation();
  const prefs = useMarkdownPrefs();
  return (
    <SettingsSection title={t("appearance.markdownSection")}>
      <SettingsRow
        title={t("appearance.lineNumbers")}
        description={t("appearance.lineNumbersDescription")}
        control={
          <Switch
            checked={prefs.lineNumbers}
            onCheckedChange={(checked) => markdownPrefsController.setLineNumbers(checked)}
            aria-label={t("appearance.lineNumbers")}
            title={t("appearance.lineNumbers")}
          />
        }
      />
    </SettingsSection>
  );
}

function FontsSection() {
  const { t } = useTranslation();
  const fonts = useFonts();
  const rows = [
    {
      key: "sans",
      title: t("appearance.sansFont"),
      description: t("appearance.sansFontDescription"),
      value: fonts.sans,
      set: (value: string) => fontController.setSans(value),
    },
    {
      key: "code",
      title: t("appearance.codeFont"),
      description: t("appearance.codeFontDescription"),
      value: fonts.code,
      set: (value: string) => fontController.setCode(value),
    },
  ] as const;
  const sizes = [
    {
      key: "size",
      title: t("appearance.fontSize"),
      description: t("appearance.fontSizeDescription"),
      value: fonts.size,
      set: (step: FontSizeStep) => fontController.setSize(step),
    },
    {
      key: "codeSize",
      title: t("appearance.codeFontSize"),
      description: t("appearance.codeFontSizeDescription"),
      value: fonts.codeSize,
      set: (step: FontSizeStep) => fontController.setCodeSize(step),
    },
  ] as const;
  const stepOptions = FONT_SIZE_STEPS.map((value) => ({
    value,
    label: t(`appearance.fontSizes.${value}`),
  }));
  return (
    <SettingsSection title={t("appearance.fontSection")}>
      {sizes.map(({ key, title, description, value, set }) => (
        <SettingsRow
          key={key}
          title={title}
          description={description}
          control={
            <div className={styles.segmented}>
              <SegmentedControl label={title} value={value} options={stepOptions} onChange={set} />
            </div>
          }
        />
      ))}
      {rows.map(({ key, title, description, value, set }) => (
        <SettingsRow
          key={key}
          title={title}
          description={description}
          control={
            value !== "" && (
              <Button size="sm" onClick={() => set("")}>
                {t("appearance.restoreDefault")}
              </Button>
            )
          }
        >
          <input
            key={value}
            className={styles.fontInput}
            type="text"
            defaultValue={value}
            placeholder={t("appearance.fontPlaceholder")}
            aria-label={title}
            spellCheck={false}
            onBlur={(event) => set(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing)
                event.currentTarget.blur();
            }}
          />
        </SettingsRow>
      ))}
    </SettingsSection>
  );
}

function AccentPicker() {
  const { t } = useTranslation();
  const { preference, resolved } = useTheme();
  const current = preference.accents[resolved.id] ?? null;
  return (
    <div className={styles.accent}>
      {ACCENT_PRESETS.map(({ id, color }) => (
        <button
          key={color}
          type="button"
          className={styles.swatch}
          style={{ background: color }}
          aria-label={t(`appearance.colors.${id}`)}
          title={t(`appearance.colors.${id}`)}
          aria-pressed={current === color}
          onClick={() => themeController.setAccent(color)}
        />
      ))}
      <label className={styles.custom} title={t("appearance.customColor")}>
        <input
          type="color"
          aria-label={t("appearance.customColorLabel")}
          value={current ?? resolved.tokens.accent}
          onChange={(event) => themeController.setAccent(event.target.value)}
        />
      </label>
    </div>
  );
}
