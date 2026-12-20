import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import {
  themeController,
  useTheme,
  type ColorScheme,
  type ThemeDefinition,
  type ThemeMode,
} from "../theme/index.ts";
import styles from "./ThemePicker.module.css";

const MODES: ReadonlyArray<ThemeMode> = ["system", "light", "dark"];

/** 将主题的真实圆角按比例缩放进缩略图，保留直角主题(0px)与圆润主题的几何差异。 */
function previewRadius(raw: string, scale = 0.6, max = 9): string {
  const px = Number.parseFloat(raw);
  if (!Number.isFinite(px) || px <= 0) return "0px";
  return `${Math.min(max, Math.round(px * scale))}px`;
}

/** 复用主题 token 绘制微缩应用界面（侧栏、消息气泡、代码块高亮、输入框发送按钮）。 */
function MiniAppPreview({
  theme,
  accent,
}: {
  readonly theme: ThemeDefinition;
  readonly accent: string;
}) {
  const tk = theme.tokens;
  const winRadius = previewRadius(tk["radius-md"], 0.65, 9);
  const itemRadius = previewRadius(tk["radius-sm"], 0.6, 5);
  const bubbleRadius = previewRadius(tk["radius-md"], 0.65, 8);

  return (
    <span
      className={styles.window}
      style={{
        background: tk["bg-panel"],
        border: `1px solid ${tk.border}`,
        borderRadius: winRadius,
      }}
    >
      <span
        className={styles.sidebar}
        style={{
          background: tk["bg-sidebar"],
          borderRight: `1px solid ${tk["border-subtle"]}`,
        }}
      >
        <span className={styles.traffic}>
          <span className={styles.trafficDot} style={{ background: tk["traffic-light-red"] }} />
          <span className={styles.trafficDot} style={{ background: tk["traffic-light-yellow"] }} />
          <span className={styles.trafficDot} style={{ background: tk["traffic-light-green"] }} />
        </span>
        <span
          className={styles.navActive}
          style={{
            background: tk["bg-sidebar-active"],
            border: `1px solid ${tk["border-sidebar-active"]}`,
            borderRadius: itemRadius,
          }}
        >
          <span className={styles.navAccentDot} style={{ background: accent }} />
          <span className={styles.navBar} style={{ width: "68%", background: tk["text-1"] }} />
        </span>
        <span className={styles.navMuted} style={{ width: "78%", background: tk["text-3"] }} />
        <span className={styles.navMuted} style={{ width: "54%", background: tk["text-3"] }} />
      </span>

      <span className={styles.main}>
        {theme.id.startsWith("ink-wash-") && (
          <svg
            className={styles.inkWashBg}
            viewBox="0 0 120 64"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              d="M12 64 Q42 36 68 42 Q90 18 120 30 L120 64 Z"
              fill={tk["text-1"]}
              opacity="0.08"
            />
            <path
              d="M44 64 Q74 42 96 48 Q110 34 120 40 L120 64 Z"
              fill={tk["text-1"]}
              opacity="0.11"
            />
          </svg>
        )}
        <span className={styles.userRow}>
          <span
            className={styles.userBubble}
            style={{
              background: tk["bg-message"],
              borderRadius: bubbleRadius,
            }}
          >
            <span
              className={styles.textBar}
              style={{ width: "80%", background: tk["text-1"], opacity: 0.85 }}
            />
          </span>
        </span>

        <span
          className={styles.codeBox}
          style={{
            background: tk["bg-inset"],
            border: `1px solid ${tk["border-subtle"]}`,
            borderRadius: itemRadius,
          }}
        >
          <span className={styles.codeLine}>
            <span
              className={styles.codeToken}
              style={{ width: "26%", background: tk["syntax-keyword"] }}
            />
            <span
              className={styles.codeToken}
              style={{ width: "42%", background: tk["syntax-function"] }}
            />
          </span>
          <span className={styles.codeLine}>
            <span
              className={styles.codeToken}
              style={{ width: "48%", background: tk["syntax-string"] }}
            />
            <span
              className={styles.codeToken}
              style={{ width: "20%", background: tk["syntax-number"] }}
            />
          </span>
        </span>

        <span
          className={styles.composer}
          style={{
            background: tk["bg-raised"],
            border: `1px solid ${tk.border}`,
            borderRadius: bubbleRadius,
          }}
        >
          <span
            className={styles.textBar}
            style={{ width: "44%", background: tk["text-3"], opacity: 0.55 }}
          />
          <span
            className={styles.sendBtn}
            style={{
              background: accent,
              borderRadius: itemRadius,
            }}
          />
        </span>
      </span>
    </span>
  );
}

/** 外观模式选择：三张窗口示意卡，直接用当前选中的浅色与深色主题配色渲染。 */
export function ThemeModePicker() {
  const { t } = useTranslation();
  const { preference, themes } = useTheme();
  const lightTheme =
    themes.find((theme) => theme.id === preference.light) ??
    themes.find((theme) => theme.colorScheme === "light")!;
  const darkTheme =
    themes.find((theme) => theme.id === preference.dark) ??
    themes.find((theme) => theme.colorScheme === "dark")!;
  const lightAccent = preference.accents[lightTheme.id] ?? lightTheme.tokens.accent;
  const darkAccent = preference.accents[darkTheme.id] ?? darkTheme.tokens.accent;

  const modeIcon = (mode: ThemeMode) => {
    switch (mode) {
      case "system":
        return <Monitor size={13} strokeWidth={1.85} className={styles.modeIcon} aria-hidden />;
      case "light":
        return <Sun size={13} strokeWidth={1.85} className={styles.modeIcon} aria-hidden />;
      case "dark":
        return <Moon size={13} strokeWidth={1.85} className={styles.modeIcon} aria-hidden />;
    }
  };

  return (
    <div className={styles.modeGrid} role="radiogroup" aria-label={t("appearance.mode")}>
      {MODES.map((mode) => {
        const selected = preference.mode === mode;
        const label = t(`appearance.modes.${mode}`);
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={selected}
            data-theme-mode={mode}
            className={styles.card}
            onClick={() => themeController.setMode(mode)}
          >
            <span className={styles.modeStage} aria-hidden>
              {mode === "system" ? (
                <>
                  <span
                    className={styles.modeLayer}
                    style={{ background: darkTheme.tokens["bg-app"] }}
                  >
                    <MiniAppPreview theme={darkTheme} accent={darkAccent} />
                  </span>
                  <span
                    className={`${styles.modeLayer} ${styles.modeSplitLight}`}
                    style={{ background: lightTheme.tokens["bg-app"] }}
                  >
                    <MiniAppPreview theme={lightTheme} accent={lightAccent} />
                  </span>
                  <span className={styles.modeSplitSeam} />
                </>
              ) : (
                <span
                  className={styles.modeLayer}
                  style={{
                    background:
                      mode === "light" ? lightTheme.tokens["bg-app"] : darkTheme.tokens["bg-app"],
                  }}
                >
                  <MiniAppPreview
                    theme={mode === "light" ? lightTheme : darkTheme}
                    accent={mode === "light" ? lightAccent : darkAccent}
                  />
                </span>
              )}
            </span>
            <span className={styles.footer}>
              <span className={styles.footerLead}>
                {modeIcon(mode)}
                <span className={styles.label}>{label}</span>
              </span>
              {selected && (
                <span className={styles.check} aria-hidden>
                  <Check size={13} strokeWidth={2.25} />
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 主题缩略图网格：
 * - 固定浅色或深色模式时，直接展示对应色系的全部主题卡片；
 * - 跟随系统模式时，顶部给出「浅色主题 / 深色主题」切换标签，按需编辑两个槽位。
 */
export function ThemeGallery() {
  const { t } = useTranslation();
  const { preference, resolved, themes } = useTheme();
  const [systemScheme, setSystemScheme] = useState<ColorScheme>(resolved.colorScheme);
  useEffect(() => {
    setSystemScheme(resolved.colorScheme);
  }, [resolved.colorScheme]);
  const activeScheme: ColorScheme = preference.mode === "system" ? systemScheme : preference.mode;

  const lightTheme =
    themes.find((theme) => theme.id === preference.light) ??
    themes.find((theme) => theme.colorScheme === "light")!;
  const darkTheme =
    themes.find((theme) => theme.id === preference.dark) ??
    themes.find((theme) => theme.colorScheme === "dark")!;

  const schemeThemes = themes.filter((theme) => theme.colorScheme === activeScheme);
  const selectedId = preference[activeScheme];
  const groupLabel =
    activeScheme === "light" ? t("appearance.lightTheme") : t("appearance.darkTheme");

  const tabs: ReadonlyArray<{
    readonly scheme: ColorScheme;
    readonly label: string;
    readonly theme: ThemeDefinition;
  }> = [
    { scheme: "light", label: t("appearance.lightTheme"), theme: lightTheme },
    { scheme: "dark", label: t("appearance.darkTheme"), theme: darkTheme },
  ];

  return (
    <div className={styles.themeGallery}>
      {preference.mode === "system" && (
        <div
          className={styles.schemeTabs}
          role="tablist"
          aria-label={t("appearance.themeSlotTabs")}
        >
          {tabs.map(({ scheme, label, theme }) => {
            const selected = activeScheme === scheme;
            const isLive = resolved.colorScheme === scheme;
            return (
              <button
                key={scheme}
                type="button"
                role="tab"
                aria-selected={selected}
                data-scheme-tab={scheme}
                className={styles.schemeTab}
                onClick={() => setSystemScheme(scheme)}
              >
                <span className={styles.schemeTabLead}>
                  {scheme === "light" ? (
                    <Sun size={13} strokeWidth={1.85} aria-hidden />
                  ) : (
                    <Moon size={13} strokeWidth={1.85} aria-hidden />
                  )}
                  <span>{label}</span>
                  {isLive && (
                    <span className={styles.activeBadge}>{t("appearance.activeNow")}</span>
                  )}
                </span>
                <span className={styles.schemeTabMeta}>
                  <span
                    className={styles.schemeTabDot}
                    style={{ background: theme.tokens["bg-panel"] }}
                    aria-hidden
                  />
                  <span className={styles.schemeTabName}>{theme.name}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className={styles.themeGrid} role="radiogroup" aria-label={groupLabel}>
        {schemeThemes.map((theme) => {
          const selected = selectedId === theme.id;
          const customAccent = preference.accents[theme.id] ?? null;
          const accent = customAccent ?? theme.tokens.accent;
          return (
            <button
              key={theme.id}
              type="button"
              role="radio"
              aria-checked={selected}
              data-theme-card={theme.id}
              className={styles.card}
              onClick={() => themeController.setTheme(activeScheme, theme.id)}
            >
              <span
                className={styles.stage}
                style={{ background: theme.tokens["bg-app"] }}
                aria-hidden
              >
                <MiniAppPreview theme={theme} accent={accent} />
              </span>
              <span className={styles.footer}>
                <span className={styles.label}>{theme.name}</span>
                <span className={styles.footerTrail}>
                  {customAccent !== null && (
                    <span
                      className={styles.customAccentDot}
                      style={{ background: customAccent }}
                      title={t("appearance.customAccentIndicator", {
                        color: customAccent.toUpperCase(),
                      })}
                      aria-hidden
                    />
                  )}
                  {selected && (
                    <span className={styles.check} aria-hidden>
                      <Check size={13} strokeWidth={2.25} />
                    </span>
                  )}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
