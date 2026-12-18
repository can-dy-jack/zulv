import { Command } from "cmdk";
import {
  AlertCircle,
  Check,
  ChevronDown,
  Layers,
  LoaderCircle,
  Search,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import {
  codeFontSizePx,
  cssFontStack,
  FONT_SIZE_DELTA,
  FONT_SIZE_STEPS,
  interfaceFontSizePx,
  parseFontFamilies,
  useFonts,
  type FontSizeStep,
} from "../theme/index.ts";
import { Popover } from "../ui/Popover.tsx";
import {
  canQueryLocalFonts,
  findFontPreset,
  FONT_PRESETS,
  getCachedLocalFonts,
  isFontAvailable,
  loadLocalFontFamilies,
  type FontSlot,
} from "./fontCatalog.ts";
import styles from "./FontSettings.module.css";

const GLYPH_STEP_CLASS: Readonly<Record<FontSizeStep, string>> = {
  sm: styles.glyphSm!,
  md: styles.glyphMd!,
  lg: styles.glyphLg!,
  xl: styles.glyphXl!,
};

/** 实时排版预览卡：同屏展示当前界面字体/字号与代码字体/字号的真实渲染效果与像素值。 */
export function TypographyPreview() {
  const { t } = useTranslation();
  const fonts = useFonts();
  const bodyPx = interfaceFontSizePx(fonts.size);
  const codePx = codeFontSizePx(fonts.size, fonts.codeSize);

  return (
    <div className={styles.previewCard} data-typography-preview="">
      <div className={styles.previewHeader}>
        <span className={styles.previewTitle}>{t("appearance.fonts.previewTitle")}</span>
        <span className={styles.previewMetrics}>
          <span>{t("appearance.fonts.previewBodyMetric", { px: bodyPx })}</span>
          <span className={styles.previewDot} aria-hidden>
            ·
          </span>
          <span>{t("appearance.fonts.previewCodeMetric", { px: codePx })}</span>
        </span>
      </div>

      <p className={styles.previewProse}>{t("appearance.fonts.previewProse")}</p>

      <pre className={styles.previewCode}>
        <code className={styles.previewCodeLine}>
          <span className={styles.tokKeyword}>const</span>{" "}
          <span className={styles.tokFn}>check</span> = (id:{" "}
          <span className={styles.tokType}>string</span>) =&gt; id !=={" "}
          <span className={styles.tokString}>&quot;0O1lI&quot;</span>;
        </code>
        <code className={styles.previewCodeLine}>
          <span className={styles.tokComment}>{t("appearance.fonts.previewCodeComment")}</span>
        </code>
      </pre>
    </div>
  );
}

/** 视觉阶梯字号选择器：用逐级放大的字样与实时像素值展示 4 个档位。 */
export function FontSizeSteps({
  slot,
  label,
  value,
  interfaceSize,
  onChange,
}: {
  readonly slot: "size" | "codeSize";
  readonly label: string;
  readonly value: FontSizeStep;
  readonly interfaceSize: FontSizeStep;
  readonly onChange: (step: FontSizeStep) => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      className={styles.sizeGrid}
      role="radiogroup"
      aria-label={label}
      data-font-size-group={slot}
    >
      {FONT_SIZE_STEPS.map((step) => {
        const selected = value === step;
        const px =
          slot === "size" ? interfaceFontSizePx(step) : codeFontSizePx(interfaceSize, step);
        const delta = FONT_SIZE_DELTA[step];
        const deltaText =
          slot === "codeSize" && delta !== 0 ? ` (${delta > 0 ? `+${delta}` : delta})` : "";
        return (
          <button
            key={step}
            type="button"
            role="radio"
            aria-checked={selected}
            data-font-size-step={step}
            className={styles.sizeCard}
            onClick={() => onChange(step)}
          >
            <span
              className={`${styles.sizeGlyphWrap} ${slot === "codeSize" ? styles.sizeGlyphCode : ""}`}
              aria-hidden
            >
              <span className={GLYPH_STEP_CLASS[step]}>{slot === "codeSize" ? "</>" : "Aa"}</span>
            </span>
            <span className={styles.sizeMeta}>
              <span className={styles.sizeName}>{t(`appearance.fontSizes.${step}`)}</span>
              <span className={styles.sizePx}>
                {px}px{deltaText}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * 字体选择器：
 * - 精选预设自动检测本机安装状态，已安装的排在前面并以真实字形自绘；
 * - 支持 Local Font Access API 时可一键加载本机全部已安装字体；
 * - 支持直接输入自定义字体名或展开「字体栈」配置多字体回退链并实时显示检测状态。
 */
export function FontFamilyPicker({
  slot,
  title,
  value,
  onChange,
}: {
  readonly slot: FontSlot;
  readonly title: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [localFonts, setLocalFonts] = useState<readonly string[] | null>(() =>
    getCachedLocalFonts(),
  );
  const [loadingLocal, setLoadingLocal] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const families = useMemo(() => parseFontFamilies(value), [value]);
  const [stackOpen, setStackOpen] = useState(() => families.length > 1);

  const fallbackVar = slot === "sans" ? "var(--font-sans-default)" : "var(--font-mono-default)";
  const sampleShort = slot === "sans" ? t("appearance.fonts.sampleSans") : "0O =>";
  const sampleList = slot === "sans" ? t("appearance.fonts.sampleSansList") : "fn() => 01";

  const presetMatch = findFontPreset(slot, value);
  const triggerLabel =
    value === "" ? t("appearance.fonts.systemDefault") : (presetMatch?.label ?? value);
  const triggerFont = value === "" ? fallbackVar : cssFontStack(value, fallbackVar);

  const presets = FONT_PRESETS[slot];
  const { availablePresets, unavailablePresets } = useMemo(() => {
    const available: (typeof presets)[number][] = [];
    const unavailable: (typeof presets)[number][] = [];
    for (const preset of presets) {
      const status = preset.bundled === true ? true : isFontAvailable(preset.family);
      if (status === false) unavailable.push(preset);
      else available.push(preset);
    }
    return { availablePresets: available, unavailablePresets: unavailable };
  }, [presets, localFonts]);

  const extraLocalFonts = useMemo(() => {
    if (localFonts === null) return [];
    const presetLower = new Set(presets.map((item) => item.family.toLowerCase()));
    return localFonts.filter((family) => !presetLower.has(family.toLowerCase()));
  }, [localFonts, presets]);

  const trimmedSearch = search.trim();
  const exactKnownMatch = useMemo(() => {
    if (trimmedSearch === "") return true;
    const lower = trimmedSearch.toLowerCase();
    if (presets.some((item) => item.family.toLowerCase() === lower)) return true;
    if (localFonts !== null && localFonts.some((name) => name.toLowerCase() === lower)) return true;
    return false;
  }, [trimmedSearch, presets, localFonts]);

  const familyStatuses = useMemo(
    () =>
      families.map((family) => ({
        family,
        available: isFontAvailable(family),
      })),
    [families, localFonts],
  );

  const singleMissing =
    !stackOpen &&
    familyStatuses.length === 1 &&
    familyStatuses[0]!.available === false &&
    familyStatuses[0]!.family;

  const selectFamily = (next: string) => {
    onChange(next);
    setOpen(false);
    setSearch("");
  };

  const handleLoadLocalFonts = async () => {
    setLoadingLocal(true);
    setLocalError(null);
    try {
      const loaded = await loadLocalFontFamilies();
      setLocalFonts(loaded);
    } catch {
      setLocalError(t("appearance.fonts.localDenied"));
    } finally {
      setLoadingLocal(false);
    }
  };

  const supportsLocal = canQueryLocalFonts();
  const showStack = stackOpen;

  return (
    <div className={styles.pickerRoot} data-font-picker={slot}>
      <div className={styles.pickerBar}>
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (!next) setSearch("");
          }}
          align="start"
          trigger={
            <button
              type="button"
              className={styles.trigger}
              aria-label={title}
              data-font-trigger={slot}
            >
              <span className={styles.triggerName} style={{ fontFamily: triggerFont }}>
                {triggerLabel}
              </span>
              <span className={styles.triggerTrail}>
                <span
                  className={styles.triggerSample}
                  style={{ fontFamily: triggerFont }}
                  aria-hidden
                >
                  {sampleShort}
                </span>
                <ChevronDown size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
              </span>
            </button>
          }
        >
          <Command className={styles.popover} loop>
            <div className={styles.searchRow}>
              <Search size={14} strokeWidth={1.75} aria-hidden />
              <Command.Input
                className={styles.searchInput}
                value={search}
                onValueChange={setSearch}
                placeholder={t("appearance.fonts.searchPlaceholder")}
                autoFocus
              />
            </div>

            <Command.List className={styles.list}>
              <Command.Empty className={styles.empty}>{t("appearance.fonts.empty")}</Command.Empty>

              <Command.Item
                value={`default ${t("appearance.fonts.systemDefault")}`}
                className={styles.item}
                onSelect={() => selectFamily("")}
              >
                <span className={styles.itemLead}>
                  <span className={styles.itemName} style={{ fontFamily: fallbackVar }}>
                    {t("appearance.fonts.systemDefault")}
                  </span>
                </span>
                <span className={styles.itemTrail}>
                  <span
                    className={styles.itemSample}
                    style={{ fontFamily: fallbackVar }}
                    aria-hidden
                  >
                    {sampleList}
                  </span>
                  {value === "" && (
                    <Check size={14} strokeWidth={2.25} className={styles.itemCheck} aria-hidden />
                  )}
                </span>
              </Command.Item>

              {availablePresets.length > 0 && (
                <Command.Group
                  heading={t("appearance.fonts.recommendedGroup")}
                  className={styles.group}
                >
                  {availablePresets.map((preset) => {
                    const selected = value.toLowerCase() === preset.family.toLowerCase();
                    const previewFont = cssFontStack(preset.family, fallbackVar);
                    return (
                      <Command.Item
                        key={preset.id}
                        value={`${preset.family} ${preset.label ?? ""} ${preset.keywords ?? ""}`}
                        className={styles.item}
                        onSelect={() => selectFamily(preset.family)}
                      >
                        <span className={styles.itemLead}>
                          <span className={styles.itemName} style={{ fontFamily: previewFont }}>
                            {preset.label ?? preset.family}
                          </span>
                          {preset.bundled === true && (
                            <span className={styles.itemBadge}>
                              {t("appearance.fonts.bundledTag")}
                            </span>
                          )}
                        </span>
                        <span className={styles.itemTrail}>
                          <span
                            className={styles.itemSample}
                            style={{ fontFamily: previewFont }}
                            aria-hidden
                          >
                            {sampleList}
                          </span>
                          {selected && (
                            <Check
                              size={14}
                              strokeWidth={2.25}
                              className={styles.itemCheck}
                              aria-hidden
                            />
                          )}
                        </span>
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              )}

              {extraLocalFonts.length > 0 && (
                <Command.Group
                  heading={t("appearance.fonts.localGroup", { count: extraLocalFonts.length })}
                  className={styles.group}
                >
                  {extraLocalFonts.map((family) => {
                    const selected = value.toLowerCase() === family.toLowerCase();
                    const previewFont = cssFontStack(family, fallbackVar);
                    return (
                      <Command.Item
                        key={`local:${family}`}
                        value={family}
                        className={styles.item}
                        onSelect={() => selectFamily(family)}
                      >
                        <span className={styles.itemLead}>
                          <span className={styles.itemName} style={{ fontFamily: previewFont }}>
                            {family}
                          </span>
                        </span>
                        <span className={styles.itemTrail}>
                          <span
                            className={styles.itemSample}
                            style={{ fontFamily: previewFont }}
                            aria-hidden
                          >
                            {sampleList}
                          </span>
                          {selected && (
                            <Check
                              size={14}
                              strokeWidth={2.25}
                              className={styles.itemCheck}
                              aria-hidden
                            />
                          )}
                        </span>
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              )}

              {unavailablePresets.length > 0 && (
                <Command.Group
                  heading={t("appearance.fonts.notInstalledGroup")}
                  className={styles.group}
                >
                  {unavailablePresets.map((preset) => {
                    const selected = value.toLowerCase() === preset.family.toLowerCase();
                    return (
                      <Command.Item
                        key={preset.id}
                        value={`${preset.family} ${preset.label ?? ""} ${preset.keywords ?? ""}`}
                        className={`${styles.item} ${styles.itemUnavailable}`}
                        onSelect={() => selectFamily(preset.family)}
                      >
                        <span className={styles.itemLead}>
                          <span className={styles.itemName}>{preset.label ?? preset.family}</span>
                          <span className={styles.itemMissingTag}>
                            {t("appearance.fonts.notInstalledTag")}
                          </span>
                        </span>
                        <span className={styles.itemTrail}>
                          {selected && (
                            <Check
                              size={14}
                              strokeWidth={2.25}
                              className={styles.itemCheck}
                              aria-hidden
                            />
                          )}
                        </span>
                      </Command.Item>
                    );
                  })}
                </Command.Group>
              )}

              {!exactKnownMatch && (
                <Command.Item
                  value={trimmedSearch}
                  className={styles.item}
                  onSelect={() => selectFamily(trimmedSearch)}
                >
                  <span className={styles.itemLead}>
                    <span className={styles.itemName}>
                      {t("appearance.fonts.useCustom", { name: trimmedSearch })}
                    </span>
                  </span>
                </Command.Item>
              )}
            </Command.List>

            {supportsLocal && localFonts === null && (
              <div className={styles.localFooter}>
                <button
                  type="button"
                  className={styles.localBtn}
                  disabled={loadingLocal}
                  onClick={() => void handleLoadLocalFonts()}
                >
                  {loadingLocal ? (
                    <LoaderCircle size={13} strokeWidth={2} aria-hidden />
                  ) : (
                    <Sparkles size={13} strokeWidth={1.85} aria-hidden />
                  )}
                  <span>
                    {loadingLocal
                      ? t("appearance.fonts.loadingLocal")
                      : t("appearance.fonts.loadLocal")}
                  </span>
                </button>
                {localError !== null && <span className={styles.localError}>{localError}</span>}
              </div>
            )}
          </Command>
        </Popover>

        <button
          type="button"
          className={styles.stackToggle}
          aria-expanded={showStack}
          data-font-stack-toggle={slot}
          title={t("appearance.fonts.stackToggleTitle")}
          onClick={() => setStackOpen((prev) => !prev)}
        >
          <Layers size={13} strokeWidth={1.85} aria-hidden />
          <span>{t("appearance.fonts.stackToggle")}</span>
        </button>
      </div>

      {singleMissing !== false && (
        <div className={styles.missingHint} data-font-missing="">
          <AlertCircle size={13} strokeWidth={1.85} aria-hidden />
          <span>{t("appearance.fonts.missingHint", { name: singleMissing })}</span>
        </div>
      )}

      {showStack && (
        <div className={styles.stackPanel} data-font-stack-panel={slot}>
          <input
            key={value}
            className={styles.stackInput}
            type="text"
            defaultValue={value}
            placeholder={
              slot === "code"
                ? t("appearance.fonts.codePlaceholder")
                : t("appearance.fontPlaceholder")
            }
            aria-label={title}
            spellCheck={false}
            onBlur={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing)
                event.currentTarget.blur();
            }}
          />
          {familyStatuses.length > 0 && (
            <div className={styles.chips}>
              {familyStatuses.map(({ family, available }) => (
                <span
                  key={family}
                  className={styles.chip}
                  data-font-status={
                    available === true ? "ready" : available === false ? "missing" : "unknown"
                  }
                >
                  <span
                    className={`${styles.chipDot} ${
                      available === true
                        ? styles.chipDotReady
                        : available === false
                          ? styles.chipDotMissing
                          : ""
                    }`}
                    aria-hidden
                  />
                  <span>{family}</span>
                  {available !== null && (
                    <span className={styles.chipStatus}>
                      {available
                        ? t("appearance.fonts.statusReady")
                        : t("appearance.fonts.statusMissing")}
                    </span>
                  )}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
