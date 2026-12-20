import { useTranslation } from "../i18n/index.ts";
import { markdownPrefsController, useMarkdownPrefs } from "../markdown/markdownPrefs.ts";
import {
  bubbleStyleController,
  DEFAULT_BUBBLE_STYLE,
  useBubbleStyle,
} from "../thread/bubbleStyle.ts";
import { decorController, useDecorSelection } from "../theme/decor/controller.ts";
import { NO_DECOR } from "../theme/decor/presets.ts";
import { Button } from "../ui/Button.tsx";
import { Switch } from "../ui/Switch.tsx";
import {
  fontController,
  themeController,
  useFonts,
  useTheme,
  type FontSizeStep,
} from "../theme/index.ts";
import { AccentColorPicker } from "./AccentColorPicker.tsx";
import { BubbleStylePicker } from "./BubbleStylePicker.tsx";
import { DecorPicker } from "./DecorPicker.tsx";
import { FontFamilyPicker, FontSizeSteps, TypographyPreview } from "./FontSettings.tsx";
import {
  isMacDesktop,
  setMenuBarIconEnabled,
  useMenuBarIconEnabled,
} from "../usage/trayDesktopPref.ts";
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
      <DecorSection />
      <BubbleSection />
      <FontsSection />
      <MarkdownSection />
      {isMacDesktop() && <DesktopSection />}
    </>
  );
}

/** macOS 桌面壳专属外观项:顶部菜单栏余额图标显隐(与"视图"菜单和托盘右键菜单实时双向同步)。 */
function DesktopSection() {
  const { t } = useTranslation();
  const enabled = useMenuBarIconEnabled();
  return (
    <SettingsSection title={t("appearance.desktopSection")}>
      <SettingsRow
        title={t("appearance.menuBarIcon")}
        description={t("appearance.menuBarIconDescription")}
        control={
          <Switch
            checked={enabled}
            onCheckedChange={setMenuBarIconEnabled}
            aria-label={t("appearance.menuBarIcon")}
            title={t("appearance.menuBarIcon")}
          />
        }
      />
    </SettingsSection>
  );
}

/** 节日等装饰(飘雪、摆件):和主题互相独立,叠加在任何主题上。 */
function DecorSection() {
  const { t } = useTranslation();
  const selection = useDecorSelection();
  return (
    <SettingsSection title={t("appearance.decor.section")}>
      <SettingsRow
        title={t("appearance.decor.title")}
        description={t("appearance.decor.description")}
        control={
          selection !== NO_DECOR && (
            <Button size="sm" onClick={() => decorController.setDecor(NO_DECOR)}>
              {t("appearance.decor.turnOff")}
            </Button>
          )
        }
      >
        <DecorPicker />
      </SettingsRow>
    </SettingsSection>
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
  return (
    <SettingsSection title={t("appearance.fontSection")}>
      <div className={styles.fontPreviewWrap}>
        <TypographyPreview />
      </div>
      {sizes.map(({ key, title, description, value, set }) => (
        <SettingsRow
          key={key}
          title={title}
          description={description}
          control={
            value !== "md" && (
              <Button size="sm" onClick={() => set("md")}>
                {t("appearance.restoreDefault")}
              </Button>
            )
          }
        >
          <FontSizeSteps
            slot={key}
            label={title}
            value={value}
            interfaceSize={fonts.size}
            onChange={set}
          />
        </SettingsRow>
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
          <FontFamilyPicker slot={key} title={title} value={value} onChange={set} />
        </SettingsRow>
      ))}
    </SettingsSection>
  );
}
