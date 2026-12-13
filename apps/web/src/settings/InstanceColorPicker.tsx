import { Check, ChevronDown } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HexColorInput, HexColorPicker } from "react-colorful";
import { useTranslation } from "../i18n/index.ts";
import { normalizeAccent } from "../theme/accent.ts";
import { ACCENT_PRESETS, useTheme } from "../theme/index.ts";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";
import styles from "./InstanceColorPicker.module.css";

interface InstanceColorPickerProps {
  readonly value: string | null;
  readonly onChange: (color: string) => void;
  /** 传入后在浮层底部提供"清除"按钮。 */
  readonly onClear?: () => void;
  readonly align?: "start" | "center" | "end";
  readonly disabled?: boolean;
}

/**
 * 实例标识颜色选择器:基于 `react-colorful` + Radix `Popover`。
 * 拖拽色盘和色相条时只更新本地预览,松手、点预设、回车或关掉浮层时才提交,避免高频发请求。
 */
export function InstanceColorPicker({
  value,
  onChange,
  onClear,
  align = "end",
  disabled = false,
}: InstanceColorPickerProps) {
  const { t } = useTranslation();
  const { resolved } = useTheme();
  const normalized = normalizeAccent(value);
  const fallback = resolved.tokens.accent;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string>(normalized ?? fallback);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  useEffect(() => {
    setDraft(normalized ?? fallback);
  }, [normalized, fallback]);

  const commit = (candidate: string) => {
    const clean = normalizeAccent(candidate);
    if (clean === null || clean === normalized) return;
    onChange(clean);
  };

  const handleOpenChange = (next: boolean) => {
    if (!next) commit(draftRef.current);
    setOpen(next);
  };

  const preset =
    normalized === null
      ? undefined
      : ACCENT_PRESETS.find((item) => item.color.toLowerCase() === normalized);
  const displayLabel =
    normalized === null
      ? t("agents.color.none")
      : preset !== undefined
        ? t(`appearance.colors.${preset.id}`)
        : normalized.toUpperCase();

  return (
    <Popover
      open={open}
      onOpenChange={handleOpenChange}
      align={align}
      trigger={
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          className={styles.trigger}
          data-instance-color-picker
        >
          <span className={styles.triggerLead}>
            <span
              className={`${styles.triggerSwatch} ${normalized === null ? styles.triggerSwatchEmpty : ""}`}
              style={normalized === null ? undefined : { background: normalized }}
              aria-hidden
            />
            <span
              className={`${styles.triggerText} ${normalized !== null && preset === undefined ? styles.triggerHex : ""}`}
            >
              {displayLabel}
            </span>
          </span>
          <ChevronDown size={13} strokeWidth={1.75} className={styles.chevron} aria-hidden />
        </Button>
      }
    >
      <div className={styles.panel}>
        <div className={styles.swatches} role="group" aria-label={t("agents.color.title")}>
          {ACCENT_PRESETS.map(({ id, color }) => {
            const lower = color.toLowerCase();
            const active = draft.toLowerCase() === lower && normalized !== null;
            return (
              <button
                key={color}
                type="button"
                className={styles.swatch}
                style={{ background: color }}
                aria-label={t(`appearance.colors.${id}`)}
                title={t(`appearance.colors.${id}`)}
                aria-pressed={active}
                onClick={() => {
                  setDraft(lower);
                  onChange(lower);
                }}
              >
                {active && <Check size={11} strokeWidth={2.5} aria-hidden />}
              </button>
            );
          })}
        </div>

        <div
          className={styles.picker}
          onPointerUp={() => commit(draftRef.current)}
          onKeyUp={() => commit(draftRef.current)}
        >
          <HexColorPicker color={draft} onChange={(next) => setDraft(next.toLowerCase())} />
        </div>

        <div className={styles.footer}>
          <div className={styles.hexWrap}>
            <span
              className={styles.triggerSwatch}
              style={{ background: normalizeAccent(draft) ?? fallback }}
              aria-hidden
            />
            <HexColorInput
              prefixed
              color={draft}
              aria-label={t("appearance.customColorLabel")}
              className={styles.hexInput}
              onChange={(next) => setDraft(next.toLowerCase())}
              onBlur={() => commit(draftRef.current)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  commit(draftRef.current);
                  setOpen(false);
                }
              }}
            />
          </div>
          {onClear !== undefined && normalized !== null && (
            <Button
              size="xs"
              variant="ghost"
              onClick={() => {
                onClear();
                setOpen(false);
              }}
            >
              {t("agents.color.clear")}
            </Button>
          )}
        </div>
      </div>
    </Popover>
  );
}
