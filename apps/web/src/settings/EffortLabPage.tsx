import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { EffortSlider } from "../agents/effort/EffortSlider.tsx";
import {
  EFFORT_VARIANTS,
  type EffortOption,
  type EffortSliderVariant,
} from "../agents/effort/types.ts";
import { thinkingLevelLabel } from "../agents/modelInfo.ts";
import { useTranslation } from "../i18n/index.ts";
import { brandColorOf } from "../icons/providerBrand.ts";
import { Button } from "../ui/Button.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./EffortLabPage.module.css";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

type PresetId = "compact3" | "claude4" | "codex5" | "full7";
type AccentPresetId = "theme" | "claude" | "deepseek" | "kiro" | "antigravity";

const PRESET_LEVELS: Readonly<Record<PresetId, ReadonlyArray<string>>> = {
  compact3: ["low", "medium", "high"],
  claude4: ["low", "medium", "high", "max"],
  codex5: ["minimal", "low", "medium", "high", "xhigh"],
  full7: ["off", "minimal", "low", "medium", "high", "xhigh", "max"],
};

const ACCENT_PRESETS: ReadonlyArray<{
  readonly id: AccentPresetId;
  readonly color: string | undefined;
}> = [
  { id: "theme", color: undefined },
  { id: "claude", color: brandColorOf("claude") },
  { id: "deepseek", color: brandColorOf("deepseek") },
  { id: "kiro", color: brandColorOf("kiro") },
  { id: "antigravity", color: brandColorOf("antigravity") },
];

const MOCK_MODELS = [
  { id: "claude-opus-4-6", name: "Claude Opus 4.6", badge: "200K–1M" },
  { id: "gpt-5.4", name: "GPT-5.4 Codex", badge: "400K" },
  { id: "gemini-3.1-pro", name: "Gemini 3.1 Pro", badge: "1M" },
] as const;

const defaultLevelFor = (ids: ReadonlyArray<string>): string =>
  ids.includes("high") ? "high" : (ids[Math.floor(ids.length / 2)] ?? ids[0] ?? "medium");

/**
 * 思考强度交互实验室(设置 → 测试 → 思考强度控件):
 * 支持切换档位数、品牌强调色、联动对比与模型选择器窄栏实景预览。
 */
export function EffortLabPage() {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<PresetId>("codex5");
  const [accentId, setAccentId] = useState<AccentPresetId>("theme");
  const [syncAll, setSyncAll] = useState(true);
  const [syncedValue, setSyncedValue] = useState<string>("high");
  const [values, setValues] = useState<Record<EffortSliderVariant, string>>({
    capsulePill: "medium",
    nebulaDrift: "xhigh",
    starStream: "high",
    pixelMatrix: "high",
    cutCrystal: "high",
    vernierDial: "medium",
    tactileRail: "high",
    equalizer: "high",
    plasmaBar: "xhigh",
    orbitalArc: "medium",
    verticalFader: "high",
    plainList: "high",
    stardustOrb: "high",
  });
  const [pickerVariant, setPickerVariant] = useState<EffortSliderVariant>("cutCrystal");
  const [mockModelId, setMockModelId] = useState<string>(MOCK_MODELS[0].id);
  const [mockContext, setMockContext] = useState<string>("200K");

  const levelIds = PRESET_LEVELS[preset];
  const options: EffortOption[] = useMemo(
    () =>
      levelIds.map((id) => ({
        id,
        label: thinkingLevelLabel({ id }, t),
      })),
    [levelIds, t],
  );

  const accentColor = ACCENT_PRESETS.find((item) => item.id === accentId)?.color;

  const resolveValue = (variant: EffortSliderVariant): string => {
    const raw = syncAll ? syncedValue : values[variant];
    return levelIds.includes(raw) ? raw : defaultLevelFor(levelIds);
  };

  const handleChange = (variant: EffortSliderVariant, next: string) => {
    if (syncAll) {
      setSyncedValue(next);
      return;
    }
    setValues((prev) => ({ ...prev, [variant]: next }));
  };

  const handlePresetChange = (nextPreset: PresetId) => {
    setPreset(nextPreset);
    const nextIds = PRESET_LEVELS[nextPreset];
    const fallback = defaultLevelFor(nextIds);
    setSyncedValue((prev) => (nextIds.includes(prev) ? prev : fallback));
    setValues((prev) => {
      const next = { ...prev };
      for (const variant of EFFORT_VARIANTS) {
        if (!nextIds.includes(next[variant.id])) next[variant.id] = fallback;
      }
      return next;
    });
  };

  const pickerModel = MOCK_MODELS.find((item) => item.id === mockModelId) ?? MOCK_MODELS[0];
  const pickerLevel = resolveValue(pickerVariant);
  const pickerLevelLabel = options.find((item) => item.id === pickerLevel)?.label ?? pickerLevel;

  return (
    <div className={styles.page}>
      <SettingsSection title={t("effortLab.controlsTitle")}>
        <SettingsRow
          title={t("effortLab.presetTitle")}
          description={t("effortLab.presetDescription")}
          control={
            <SegmentedControl
              value={preset}
              label={t("effortLab.presetTitle")}
              onChange={handlePresetChange}
              options={[
                { value: "compact3", label: t("effortLab.presets.compact3") },
                { value: "claude4", label: t("effortLab.presets.claude4") },
                { value: "codex5", label: t("effortLab.presets.codex5") },
                { value: "full7", label: t("effortLab.presets.full7") },
              ]}
            />
          }
        />

        <SettingsRow
          title={t("effortLab.accentTitle")}
          description={t("effortLab.accentDescription")}
          control={
            <div
              className={styles.swatches}
              role="radiogroup"
              aria-label={t("effortLab.accentTitle")}
            >
              {ACCENT_PRESETS.map((item) => {
                const selected = item.id === accentId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={styles.swatch}
                    data-active={selected || undefined}
                    onClick={() => setAccentId(item.id)}
                  >
                    <span
                      className={styles.swatchDot}
                      style={item.color === undefined ? undefined : { background: item.color }}
                      aria-hidden
                    />
                    <span>{t(`effortLab.accents.${item.id}`)}</span>
                  </button>
                );
              })}
            </div>
          }
        />

        <SettingsRow
          title={t("effortLab.syncTitle")}
          description={t("effortLab.syncDescription")}
          control={
            <Switch
              checked={syncAll}
              onCheckedChange={setSyncAll}
              aria-label={t("effortLab.syncTitle")}
            />
          }
        />
      </SettingsSection>

      <SettingsSection title={t("effortLab.galleryTitle", { total: EFFORT_VARIANTS.length })}>
        <div className={styles.galleryWrap}>
          <p className={styles.galleryHint}>{t("effortLab.galleryHint")}</p>
          <div className={styles.grid}>
            {EFFORT_VARIANTS.map((meta, index) => {
              const current = resolveValue(meta.id);
              const currentLabel = options.find((item) => item.id === current)?.label ?? current;
              const isPickerSelected = pickerVariant === meta.id;
              return (
                <article
                  key={meta.id}
                  className={styles.card}
                  data-effort-card={meta.id}
                  data-selected={isPickerSelected || undefined}
                >
                  <header className={styles.cardHead}>
                    <div className={styles.cardTitleGroup}>
                      <span className={styles.cardIndex}>{String(index + 1).padStart(2, "0")}</span>
                      <h4 className={styles.cardTitle}>
                        {t(`effortLab.variants.${meta.id}.name`)}
                      </h4>
                    </div>
                    <code className={styles.variantCode}>{meta.id}</code>
                  </header>

                  <p className={styles.cardDesc}>
                    {t(`effortLab.variants.${meta.id}.description`)}
                  </p>

                  <div className={styles.stage} data-orientation={meta.orientation}>
                    <EffortSlider
                      variant={meta.id}
                      options={options}
                      value={current}
                      accentColor={accentColor}
                      ariaLabel={t(`effortLab.variants.${meta.id}.name`)}
                      onChange={(next) => handleChange(meta.id, next)}
                    />
                  </div>

                  <footer className={styles.cardFoot}>
                    <span className={styles.cardStatus}>
                      {t("effortLab.currentValue", { label: currentLabel, id: current })}
                    </span>
                    <Button
                      variant={isPickerSelected ? "primary" : "ghost"}
                      size="xs"
                      onClick={() => setPickerVariant(meta.id)}
                    >
                      {isPickerSelected
                        ? t("effortLab.inPickerActive")
                        : t("effortLab.previewInPicker")}
                    </Button>
                  </footer>
                </article>
              );
            })}
          </div>
        </div>
      </SettingsSection>

      <SettingsSection title={t("effortLab.pickerSectionTitle")}>
        <SettingsRow
          title={t("effortLab.pickerTitle")}
          description={t("effortLab.pickerDescription")}
        >
          <div className={styles.pickerTabs} role="tablist" aria-label={t("effortLab.pickerTitle")}>
            {EFFORT_VARIANTS.map((meta) => (
              <Button
                key={meta.id}
                role="tab"
                aria-selected={pickerVariant === meta.id}
                variant={pickerVariant === meta.id ? "primary" : "outline"}
                size="xs"
                onClick={() => setPickerVariant(meta.id)}
              >
                {t(`effortLab.variants.${meta.id}.name`)}
              </Button>
            ))}
          </div>

          <div className={styles.pickerStage}>
            <div className={styles.pickerPopover} data-density="compact">
              <div className={styles.pickerModels}>
                <div className={styles.pickerSearch}>{t("effortLab.pickerMockSearch")}</div>
                <div className={styles.pickerModelList}>
                  {MOCK_MODELS.map((model) => {
                    const selected = model.id === pickerModel.id;
                    return (
                      <button
                        key={model.id}
                        type="button"
                        className={styles.pickerModelRow}
                        data-selected={selected || undefined}
                        onClick={() => setMockModelId(model.id)}
                      >
                        <span className={styles.pickerModelName}>{model.name}</span>
                        <span className={styles.pickerModelBadge}>{model.badge}</span>
                      </button>
                    );
                  })}
                </div>
                <div className={styles.pickerTriggerHint}>
                  <span>{pickerModel.name}</span>
                  <span className={styles.pickerTriggerDot}>·</span>
                  <span>{pickerLevelLabel}</span>
                </div>
              </div>

              <div className={styles.pickerColumn}>
                <div className={styles.pickerColumnHead}>
                  <span className={styles.pickerColumnLabel}>{t("thinking.pick")}</span>
                  <span className={styles.pickerColumnModel}>{pickerModel.name}</span>
                </div>
                <div className={styles.pickerColumnBody}>
                  <EffortSlider
                    variant={pickerVariant}
                    options={options}
                    value={pickerLevel}
                    accentColor={accentColor}
                    compact
                    ariaLabel={t("thinking.pick")}
                    onChange={(next) => handleChange(pickerVariant, next)}
                  />
                </div>
                <div className={styles.pickerContextHead}>{t("contextWindow.pick")}</div>
                <div className={styles.pickerContextList}>
                  {(["200K", "1M"] as const).map((size) => (
                    <button
                      key={size}
                      type="button"
                      className={styles.pickerContextRow}
                      data-selected={mockContext === size || undefined}
                      onClick={() => setMockContext(size)}
                    >
                      <span>{size}</span>
                      {mockContext === size && (
                        <Check
                          size={13}
                          strokeWidth={2}
                          className={styles.pickerCheck}
                          aria-hidden
                        />
                      )}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </SettingsRow>
      </SettingsSection>
    </div>
  );
}
