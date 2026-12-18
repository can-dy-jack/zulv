import { Check, ChevronDown } from "lucide-react";
import { useEffect, useState } from "react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { useTranslation } from "../i18n/index.ts";
import { deriveAccentTokens, normalizeAccent } from "../theme/accent.ts";
import { ACCENT_PRESETS, themeController, useTheme } from "../theme/index.ts";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";
import styles from "./AccentColorPicker.module.css";

/**
 * 强调色选择器：
 * - 第一格展示当前主题自带默认色，点击即可恢复默认；
 * - 预设色板 + 基于 `react-colorful` 的实时拾色浮层（拖拽色盘直接同步整页）；
 * - 下方附一条实时效果预览带，直观展示主按钮反色、选中浅底、链接色与聚焦光晕。
 */
export function AccentColorPicker() {
  const { t } = useTranslation();
  const { preference, resolved, themes } = useTheme();
  const baseTheme = themes.find((theme) => theme.id === resolved.id) ?? resolved;
  const defaultAccent = baseTheme.tokens.accent;
  const customAccent = preference.accents[resolved.id] ?? null;

  const isPreset =
    customAccent !== null &&
    ACCENT_PRESETS.some((item) => item.color.toLowerCase() === customAccent.toLowerCase());
  const isCustomHex = customAccent !== null && !isPreset;

  const activeColor = customAccent ?? normalizeAccent(defaultAccent) ?? "#3d8bff";
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string>(activeColor);

  useEffect(() => {
    setDraft(activeColor);
  }, [activeColor]);

  const applyColor = (next: string) => {
    const lower = next.toLowerCase();
    setDraft(lower);
    const clean = normalizeAccent(lower);
    if (clean !== null) themeController.setAccent(clean);
  };

  return (
    <div className={styles.root}>
      <div className={styles.controls}>
        <button
          type="button"
          className={styles.defaultBtn}
          aria-pressed={customAccent === null}
          data-accent-default=""
          title={t("appearance.themeDefaultAccent", { theme: resolved.name })}
          onClick={() => themeController.setAccent(null)}
        >
          <span
            className={styles.defaultDot}
            style={{ background: defaultAccent, color: baseTheme.tokens["accent-fg"] }}
            aria-hidden
          >
            {customAccent === null && <Check size={11} strokeWidth={2.5} />}
          </span>
          <span>{t("appearance.themeDefault")}</span>
        </button>

        <span className={styles.divider} aria-hidden />

        <div className={styles.swatches} role="group" aria-label={t("appearance.accent")}>
          {ACCENT_PRESETS.map(({ id, color }) => {
            const active = customAccent?.toLowerCase() === color.toLowerCase();
            const fg = deriveAccentTokens(color, resolved.colorScheme)["accent-fg"];
            return (
              <button
                key={color}
                type="button"
                className={styles.swatch}
                style={{ background: color, color: fg }}
                aria-label={t(`appearance.colors.${id}`)}
                title={t(`appearance.colors.${id}`)}
                aria-pressed={active}
                data-accent-preset={id}
                onClick={() => themeController.setAccent(color)}
              >
                {active && <Check size={12} strokeWidth={2.5} aria-hidden />}
              </button>
            );
          })}
        </div>

        <Popover
          open={open}
          onOpenChange={setOpen}
          align="start"
          trigger={
            <button
              type="button"
              className={styles.customTrigger}
              data-active={isCustomHex ? "true" : undefined}
              data-accent-custom=""
              aria-label={t("appearance.customColorLabel")}
              title={t("appearance.customColor")}
            >
              {isCustomHex ? (
                <>
                  <span
                    className={styles.customSwatch}
                    style={{ background: customAccent }}
                    aria-hidden
                  />
                  <span className={styles.customHex}>{customAccent.toUpperCase()}</span>
                </>
              ) : (
                <>
                  <span className={styles.wheelSwatch} aria-hidden />
                  <span>{t("appearance.customColorShort")}</span>
                </>
              )}
              <ChevronDown size={13} strokeWidth={1.75} className={styles.chevron} aria-hidden />
            </button>
          }
        >
          <div className={styles.panel}>
            <div className={styles.picker}>
              <HexColorPicker color={draft} onChange={applyColor} />
            </div>

            <div className={styles.popoverFooter}>
              <div className={styles.hexWrap}>
                <span
                  className={styles.hexDot}
                  style={{ background: normalizeAccent(draft) ?? activeColor }}
                  aria-hidden
                />
                <HexColorInput
                  prefixed
                  color={draft}
                  aria-label={t("appearance.customColorLabel")}
                  className={styles.hexInput}
                  onChange={applyColor}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") setOpen(false);
                  }}
                />
              </div>
              {customAccent !== null && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    themeController.setAccent(null);
                    setOpen(false);
                  }}
                >
                  {t("appearance.restoreDefault")}
                </Button>
              )}
            </div>
          </div>
        </Popover>
      </div>

      <div className={styles.previewStrip} data-accent-preview="" aria-hidden>
        <span className={styles.previewLabel}>{t("appearance.accentPreview.title")}</span>
        <div className={styles.previewItems}>
          <span className={styles.previewPrimary}>{t("appearance.accentPreview.primary")}</span>
          <span className={styles.previewBadge}>{t("appearance.accentPreview.selected")}</span>
          <span className={styles.previewLink}>{t("appearance.accentPreview.link")}</span>
          <span className={styles.previewRunning}>
            <span className={styles.previewGlowDot} />
            <span>{t("appearance.accentPreview.running")}</span>
          </span>
        </div>
      </div>
    </div>
  );
}
