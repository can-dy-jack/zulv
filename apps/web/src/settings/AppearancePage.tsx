import { useTranslation } from "../i18n/index.ts";
import { markdownPrefsController, useMarkdownPrefs } from "../markdown/markdownPrefs.ts";
import {
  bubbleStyleController,
  DEFAULT_BUBBLE_STYLE,
  useBubbleStyle,
} from "../thread/bubbleStyle.ts";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import {
  FONT_SIZE_STEPS,
  fontController,
  themeController,
  useFonts,
  useTheme,
  type FontSizeStep,
} from "../theme/index.ts";
import { AccentColorPicker } from "./AccentColorPicker.tsx";
import { BubbleStylePicker } from "./BubbleStylePicker.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./SettingsDialog.module.css";
import { ThemeGallery, ThemeModePicker } from "./ThemePicker.tsx";

/** 外观:选择模式、浅色/深色主题与强调色。 */
export function AppearancePage() {
  const { t } = useTranslation();
  const { preference, resolved } = useTheme();
  const themeTitle =
    preference.mode === "light"
      ? t("appearance.lightTheme")
      : preference.mode === "dark"
        ? t("appearance.darkTheme")
        : t("appearance.themeChoice");
  const themeDescription =
    preference.mode === "light"
      ? t("appearance.lightThemeDescription")
      : preference.mode === "dark"
        ? t("appearance.darkThemeDescription")
        : t("appearance.themeChoiceDescription");

  return (
    <>
      <SettingsSection title={t("appearance.themeSection")}>
        <SettingsRow title={t("appearance.mode")} description={t("appearance.modeDescription")}>
          <ThemeModePicker />
        </SettingsRow>
        <SettingsRow title={themeTitle} description={themeDescription}>
          <ThemeGallery />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t("appearance.accentSection")}>
        <SettingsRow
          title={t("appearance.accent")}
          description={t("appearance.accentDescription")}
          control={
            <>
              <span className={styles.themeScopeBadge}>
                <span
                  className={styles.themeScopeDot}
                  style={{ background: resolved.tokens["bg-panel"] }}
                  aria-hidden
                />
                <span>{t("appearance.accentForTheme", { theme: resolved.name })}</span>
              </span>
              {preference.accents[resolved.id] !== undefined && (
                <Button size="sm" onClick={() => themeController.setAccent(null)}>
                  {t("appearance.restoreDefault")}
                </Button>
              )}
            </>
          }
        >
          <AccentColorPicker />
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
