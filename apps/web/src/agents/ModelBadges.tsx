import type { AgentModel, ModelPricingTier } from "@zulv/contracts";
import { Brain, ImageIcon, ImagePlus } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Tooltip } from "../ui/Tooltip.tsx";
import type { zhCN } from "../i18n/locales/zh-CN.ts";
import {
  contextSizeLabel,
  formatMultiplier,
  formatTokens,
  formatUsd,
  selectableContextWindows,
  selectableThinkingLevels,
  supportsImageInput,
  supportsImageOutput,
  thinkingLevelLabel,
} from "./modelInfo.ts";
import styles from "./ModelBadges.module.css";

// 不直接用 i18next 的 `t` 类型:翻译 key 多到一定程度,带参数的调用会让类型实例化过深(TS2589)。
// 这里只列出用到的 key,调用处用 `modelTranslate(t)` 换成这个窄类型。
type ModelInfoKey = `modelInfo.${Extract<keyof (typeof zhCN)["modelInfo"], string>}`;
type Translate = ((key: ModelInfoKey, options?: Record<string, string>) => string) &
  Parameters<typeof thinkingLevelLabel>[1];

export const modelTranslate = (t: ReturnType<typeof useTranslation>["t"]): Translate =>
  t as unknown as Translate;

const TIER_LABEL_KEY: Readonly<Record<ModelPricingTier, ModelInfoKey>> = {
  low: "modelInfo.pricingTierLow",
  medium: "modelInfo.pricingTierMedium",
  high: "modelInfo.pricingTierHigh",
};

function formatRatesParts(
  rates: {
    readonly input?: number | undefined;
    readonly cacheRead?: number | undefined;
    readonly cacheWrite?: number | undefined;
    readonly output?: number | undefined;
  },
  t: Translate,
): string | null {
  const parts = [
    ...(rates.input === undefined
      ? []
      : [t("modelInfo.pricingInput", { price: formatUsd(rates.input) })]),
    ...(rates.cacheRead === undefined
      ? []
      : [t("modelInfo.pricingCacheRead", { price: formatUsd(rates.cacheRead) })]),
    ...(rates.cacheWrite === undefined
      ? []
      : [t("modelInfo.pricingCacheWrite", { price: formatUsd(rates.cacheWrite) })]),
    ...(rates.output === undefined
      ? []
      : [t("modelInfo.pricingOutput", { price: formatUsd(rates.output) })]),
  ];
  return parts.length === 0 ? null : parts.join(" · ");
}

/** 一个模型已知的价格说明(逐行,给悬停提示和右侧详情栏用);不知道返回空数组。 */
export function describePricing(model: AgentModel | undefined, t: Translate): string[] {
  if (model === undefined) return [];
  if (model.free === true) return [t("modelInfo.pricingFree")];
  if (model.extraCost === true) return [t("modelInfo.extraCost")];
  const pricing = model.pricing;
  if (pricing === undefined) return [];
  const lines: string[] = [];
  if (pricing.multiplier !== undefined) {
    const value = formatMultiplier(pricing.multiplier);
    lines.push(
      pricing.multiplierUnit === undefined
        ? t("modelInfo.pricingMultiplierOnly", { value })
        : t("modelInfo.pricingMultiplier", { value, unit: pricing.multiplierUnit }),
    );
    return lines;
  }
  const mainRates = formatRatesParts(pricing, t);
  const tierLabel = pricing.tier === undefined ? null : t(TIER_LABEL_KEY[pricing.tier]);
  if (mainRates !== null && tierLabel !== null) {
    lines.push(t("modelInfo.pricingTieredRates", { tier: tierLabel, rates: mainRates }));
  } else if (mainRates !== null) {
    lines.push(t("modelInfo.pricingRates", { rates: mainRates }));
  } else if (tierLabel !== null) {
    lines.push(t("modelInfo.pricingTierOnly", { tier: tierLabel }));
  }
  if (pricing.sidekickFree === true) {
    lines.push(t("modelInfo.pricingSidekickFree"));
  } else if (pricing.sidekick !== undefined) {
    const sidekickRates = formatRatesParts(pricing.sidekick, t);
    if (sidekickRates !== null) {
      lines.push(t("modelInfo.pricingSidekickRates", { rates: sidekickRates }));
    }
  }
  return lines;
}

/** 一个模型已知的信息,逐行写出来(给悬停提示用);什么都不知道返回空数组。 */
export function describeModel(model: AgentModel | undefined, t: Translate): string[] {
  if (model === undefined) return [];
  const caps = model.capabilities;
  const capLines: string[] = [];
  if (caps !== undefined) {
    const levels = selectableThinkingLevels(model);
    const contextOptions = selectableContextWindows(model);
    capLines.push(
      ...(contextOptions.length > 0
        ? [t("modelInfo.contextOptions", { value: contextOptions.map(formatTokens).join(" / ") })]
        : caps.contextWindow === undefined
          ? []
          : [t("modelInfo.context", { value: formatTokens(caps.contextWindow) })]),
      ...(caps.maxOutput === undefined
        ? []
        : [t("modelInfo.maxOutput", { value: formatTokens(caps.maxOutput) })]),
      ...(supportsImageInput(model) === "unknown"
        ? []
        : [
            supportsImageInput(model) === "yes"
              ? t("modelInfo.imageInput")
              : t("modelInfo.noImageInput"),
          ]),
      ...(supportsImageOutput(model) === "yes" ? [t("modelInfo.imageOutput")] : []),
      ...(levels.length > 0
        ? [
            t("modelInfo.thinkingLevels", {
              levels: levels.map((level) => thinkingLevelLabel(level, t)).join(" / "),
            }),
          ]
        : caps.thinkingLevels !== undefined
          ? [t("modelInfo.noThinking")]
          : []),
    );
  }
  const pricingLines = describePricing(model, t);
  const estimated = capLines.length > 0 && model.capabilitiesEstimated === true;
  return [...capLines, ...pricingLines, ...(estimated ? [t("modelInfo.estimated")] : [])];
}

/** 模型确定有的能力图标(识图、生图),各带自己的悬停说明;不知道和确定没有的都不画。没有可画的返回 null。 */
export function CapabilityIcons({ model }: { readonly model: AgentModel | undefined }) {
  const t = modelTranslate(useTranslation().t);
  const items = [
    ...(supportsImageInput(model) === "yes"
      ? [{ key: "image-input", Icon: ImageIcon, label: t("modelInfo.imageInput") }]
      : []),
    ...(supportsImageOutput(model) === "yes"
      ? [{ key: "image-output", Icon: ImagePlus, label: t("modelInfo.imageOutput") }]
      : []),
  ];
  if (items.length === 0) return null;
  return (
    <span
      className={styles.capabilities}
      data-estimated={model?.capabilitiesEstimated === true || undefined}
      data-model-capabilities
    >
      {items.map(({ key, Icon, label }) => (
        <Tooltip
          key={key}
          side="right"
          sideOffset={8}
          delayDuration={250}
          trigger={
            <span className={styles.capability} data-badge={key} aria-label={label} role="img">
              <Icon size={14} strokeWidth={1.75} aria-hidden />
            </span>
          }
        >
          {label}
        </Tooltip>
      ))}
    </span>
  );
}

interface ModelBadgesProps {
  readonly model: AgentModel | undefined;
  /** 选择器里用:只留上下文和图片。 */
  readonly compact?: boolean;
}

/** 模型能力的小标签:上下文/最大输出、图片输入、生图、思考强度。不知道的不画;完整内容在悬停提示里。 */
export function ModelBadges({ model, compact = false }: ModelBadgesProps) {
  const { t } = useTranslation();
  const caps = model?.capabilities;
  if (model === undefined || caps === undefined) return null;
  const lines = describeModel(model, modelTranslate(t));
  if (lines.length === 0) return null;
  const context = contextSizeLabel(model);
  const size =
    context === null
      ? null
      : compact || caps.maxOutput === undefined
        ? context
        : `${context} / ${formatTokens(caps.maxOutput)}`;
  return (
    <span
      className={styles.badges}
      data-estimated={model.capabilitiesEstimated === true || undefined}
      data-model-badges
      title={lines.join("\n")}
    >
      {size !== null && <span className={styles.size}>{size}</span>}
      {supportsImageInput(model) === "yes" && (
        <ImageIcon size={12} strokeWidth={1.75} data-badge="image-input" aria-hidden />
      )}
      {!compact && supportsImageOutput(model) === "yes" && (
        <ImagePlus size={12} strokeWidth={1.75} data-badge="image-output" aria-hidden />
      )}
      {!compact && selectableThinkingLevels(model).length > 0 && (
        <Brain size={12} strokeWidth={1.75} data-badge="thinking" aria-hidden />
      )}
    </span>
  );
}
