import type { AgentInfo } from "@zulv/contracts";
import { useState, type CSSProperties } from "react";
import { setAgentColor, setAgentIcon } from "../../agents/agents.ts";
import {
  DEFAULT_EFFORT_VARIANT,
  isEffortSliderVariant,
  resolveEffortAccentInfo,
  setAgentEffortVariant,
  useStoredAgentEffortVariant,
} from "../../agents/effort/effortPreferences.ts";
import { EffortSlider } from "../../agents/effort/EffortSlider.tsx";
import { EFFORT_VARIANTS } from "../../agents/effort/types.ts";
import { useTranslation } from "../../i18n/index.ts";
import { errorText } from "../../i18n/messages.ts";
import { ProviderIcon } from "../../icons/ProviderIcon.tsx";
import { Button } from "../../ui/Button.tsx";
import { Select } from "../../ui/Select.tsx";
import { IconPicker } from "../IconPicker.tsx";
import { InstanceColorPicker } from "../InstanceColorPicker.tsx";
import { openSettings } from "../openSettings.ts";
import { SettingsRow } from "../primitives.tsx";
import styles from "./AgentCustomizeTab.module.css";

const DEFAULT_EFFORT_SELECT_VALUE = "__default__";

/** 个性化 Tab：图标、实例标识颜色（带实时列表项预览）与思考强度滑块样式。 */
export function AgentCustomizeTab({ agent }: { readonly agent: AgentInfo }) {
  const { t } = useTranslation();
  const [busyColor, setBusyColor] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const storedVariant = useStoredAgentEffortVariant(agent.id);
  const effectiveVariant = storedVariant ?? DEFAULT_EFFORT_VARIANT;
  const accentInfo = resolveEffortAccentInfo(agent);
  const [previewLevel, setPreviewLevel] = useState("medium");

  const defaultVariantName = t(`effortLab.variants.${DEFAULT_EFFORT_VARIANT}.name`);
  const options = [
    {
      value: DEFAULT_EFFORT_SELECT_VALUE,
      label: t("agents.effortStyle.defaultOption", { name: defaultVariantName }),
    },
    ...EFFORT_VARIANTS.map((meta, index) => ({
      value: meta.id,
      label: `${String(index + 1).padStart(2, "0")} · ${t(`effortLab.variants.${meta.id}.name`)}`,
    })),
  ];

  const previewOptions = [
    { id: "low", label: t("thinking.level.low") },
    { id: "medium", label: t("thinking.level.medium") },
    { id: "high", label: t("thinking.level.high") },
    { id: "max", label: t("thinking.level.max") },
  ];

  const meta = EFFORT_VARIANTS.find((item) => item.id === effectiveVariant);

  const updateColor = async (color: string | null) => {
    setBusyColor(true);
    setError(null);
    try {
      await setAgentColor(agent.id, color);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusyColor(false);
    }
  };

  return (
    <div className={styles.root} data-agent-tab-panel="customize">
      {agent.id !== "demo" && (
        <div className={styles.card}>
          <SettingsRow
            title={t("agents.icon.title")}
            description={t("agents.customize.iconHint")}
            control={
              <IconPicker
                agent={agent}
                onChange={(icon) => {
                  setError(null);
                  setAgentIcon(agent.id, icon).catch((reason: unknown) =>
                    setError(errorText(reason)),
                  );
                }}
              />
            }
          />
          <SettingsRow
            title={t("agents.color.title")}
            description={t("agents.color.hint")}
            control={
              <InstanceColorPicker
                value={agent.color ?? null}
                disabled={busyColor}
                onChange={(color) => void updateColor(color)}
                onClear={() => void updateColor(null)}
              />
            }
          >
            <div
              className={styles.identityPreview}
              data-colored={agent.color !== undefined || undefined}
              style={
                agent.color === undefined
                  ? undefined
                  : ({ "--preview-color": agent.color } as CSSProperties)
              }
            >
              <ProviderIcon agent={agent} size="md" />
              <span className={styles.identityPreviewName}>{agent.name}</span>
              <span className={styles.identityPreviewSub}>
                {t("agents.customize.previewCaption")}
              </span>
            </div>
            {error !== null && <div className="form-error">{error}</div>}
          </SettingsRow>
        </div>
      )}

      <div className={styles.card}>
        <SettingsRow
          title={t("agents.effortStyle.title")}
          description={t("agents.effortStyle.hint")}
          control={
            <Select
              value={storedVariant ?? DEFAULT_EFFORT_SELECT_VALUE}
              options={options}
              label={t("agents.effortStyle.selectLabel")}
              onChange={(next) => {
                if (next === DEFAULT_EFFORT_SELECT_VALUE) {
                  setAgentEffortVariant(agent.id, null);
                } else if (isEffortSliderVariant(next)) {
                  setAgentEffortVariant(agent.id, next);
                }
              }}
            />
          }
        >
          <div className={styles.effortCard} data-effort-setting={agent.id}>
            <div className={styles.effortPreview} data-orientation={meta?.orientation}>
              <EffortSlider
                variant={effectiveVariant}
                options={previewOptions}
                value={previewLevel}
                onChange={setPreviewLevel}
                accentColor={accentInfo.color}
                compact
                ariaLabel={t("agents.effortStyle.selectLabel")}
              />
            </div>
            <div className={styles.effortMeta}>
              <span className={styles.effortColorSource} data-accent-source={accentInfo.source}>
                <span
                  className={styles.effortSwatch}
                  style={
                    accentInfo.color === undefined ? undefined : { background: accentInfo.color }
                  }
                  aria-hidden
                />
                {t(`agents.effortStyle.colorSource.${accentInfo.source}`)}
              </span>
              <Button variant="ghost" size="xs" onClick={() => openSettings("effortLab")}>
                {t("agents.effortStyle.openLab", { total: EFFORT_VARIANTS.length })}
              </Button>
            </div>
          </div>
        </SettingsRow>
      </div>
    </div>
  );
}
