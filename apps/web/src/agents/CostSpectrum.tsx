import type { AgentModel } from "@zulv/contracts";
import { useState, type CSSProperties } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Tooltip } from "../ui/Tooltip.tsx";
import {
  availableCostMetrics,
  costBarPosition,
  metricScaleBounds,
  modelMetricPrice,
  type CostMetric,
} from "./costScale.ts";
import { describePricing, modelTranslate } from "./ModelBadges.tsx";
import { formatMultiplier, formatUsd } from "./modelInfo.ts";
import styles from "./CostSpectrum.module.css";

interface CostSpectrumProps {
  /** 当前选中的模型;没有价格或额度数据时不渲染。 */
  readonly model: AgentModel | undefined;
  /** 同一个 Provider 下的模型列表,用来算价格条的对数范围。 */
  readonly scaleModels?: ReadonlyArray<AgentModel> | undefined;
  /** 当前模型支持调节思考强度时,在标题旁提醒"思考越深消耗越多"。 */
  readonly showEffortHint?: boolean;
}

const METRIC_LABEL_KEY = {
  input: "costSpectrum.input",
  cacheRead: "costSpectrum.cacheRead",
  output: "costSpectrum.output",
  multiplier: "costSpectrum.multiplier",
  allowance: "costSpectrum.allowance",
} as const;

/**
 * 右侧思考强度栏底部的价格/额度可视化面板:
 * - 绿→黄→橙→紫渐变圆柱条,按对数刻度标出选中模型在所选维度上的相对位置;
 * - 下方 1~3 个可点击卡片(输入 / 缓存 / 输出,积分倍率,或 Go 共用额度),点击切换维度并查看对应值与色条位置。
 */
export function CostSpectrum({ model, scaleModels, showEffortHint = false }: CostSpectrumProps) {
  const { t } = useTranslation();
  const [selectedMetric, setSelectedMetric] = useState<CostMetric>("input");
  const metrics = availableCostMetrics(model);
  if (model === undefined || metrics.length === 0) return null;

  const activeMetric = metrics.includes(selectedMetric) ? selectedMetric : metrics[0]!;
  const pool = scaleModels !== undefined && scaleModels.length > 0 ? scaleModels : [model];
  const bounds = metricScaleBounds(pool, activeMetric);
  const activePrice = modelMetricPrice(model, activeMetric);
  if (activePrice === null) return null;

  const position = costBarPosition(activePrice, bounds);
  const fullPricingLines = describePricing(model, modelTranslate(t));
  const metricLabel = t(METRIC_LABEL_KEY[activeMetric]);
  const multiplierUnit = model.pricing?.multiplierUnit;
  const allowance = model.allowance;
  const formatMetricValue = (metric: CostMetric, value: number) => {
    if (metric === "allowance" && allowance !== undefined) {
      return `~${allowance.requestsPer5h.toLocaleString()} ${t("costSpectrum.per5h")}`;
    }
    if (metric === "multiplier") {
      return multiplierUnit === undefined
        ? formatMultiplier(value)
        : `${formatMultiplier(value)} ${multiplierUnit}`;
    }
    return `${formatUsd(value)} / 1M`;
  };

  const tooltipLines =
    activeMetric === "allowance" && allowance !== undefined
      ? [
          t("model.allowanceHint", { requests: allowance.requestsPer5h.toLocaleString() }),
          ...fullPricingLines,
        ]
      : fullPricingLines;

  const selectedDot = (
    <span
      className={styles.dotSelected}
      style={{ "--pos": `${(position * 100).toFixed(2)}%` } as CSSProperties}
      data-cost-dot="selected"
    />
  );

  const sidekick = model.pricing?.sidekick;
  const sidekickFree = model.pricing?.sidekickFree === true;

  return (
    <div className={styles.root} data-cost-spectrum>
      <div className={styles.header}>
        <span className={styles.title}>{t("costSpectrum.title")}</span>
        {showEffortHint && (
          <span className={styles.effortHint}>{t("costSpectrum.effortHint")}</span>
        )}
      </div>

      <div className={styles.trackArea}>
        <div className={styles.track} aria-hidden>
          <div className={styles.dotRail}>
            <Tooltip side="top" sideOffset={6} delayDuration={150} trigger={selectedDot}>
              <div className={styles.tipLines}>
                <div className={styles.tipTitle}>
                  {model.name} ·{" "}
                  {activeMetric === "allowance" && allowance !== undefined
                    ? `${t(`model.allowance.${allowance.level}`)} (${formatMetricValue(activeMetric, activePrice)})`
                    : `${metricLabel} ${
                        model.free === true
                          ? t("model.free")
                          : formatMetricValue(activeMetric, activePrice)
                      }`}
                </div>
                {tooltipLines.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            </Tooltip>
          </div>
        </div>
      </div>

      <div className={styles.metrics} role="radiogroup" aria-label={t("costSpectrum.metricGroup")}>
        {metrics.map((metric) => {
          const price = modelMetricPrice(model, metric);
          if (price === null) return null;
          const active = metric === activeMetric;
          const isAllowance = metric === "allowance" && allowance !== undefined;
          const cardLabel = isAllowance
            ? `${t(METRIC_LABEL_KEY[metric])} · ${t(`model.allowance.${allowance.level}`)}`
            : t(METRIC_LABEL_KEY[metric]);
          const amount = isAllowance
            ? `~${allowance.requestsPer5h.toLocaleString()}`
            : metric === "multiplier"
              ? formatMultiplier(price)
              : formatUsd(price);
          const unit = isAllowance
            ? t("costSpectrum.per5h")
            : metric === "multiplier"
              ? (multiplierUnit ?? "")
              : "/1M";
          return (
            <button
              key={metric}
              type="button"
              role="radio"
              aria-checked={active}
              className={styles.metricCard}
              data-cost-metric={metric}
              data-free={model.free === true || undefined}
              title={
                isAllowance
                  ? tooltipLines.join("\n")
                  : `${t(METRIC_LABEL_KEY[metric])} ${formatMetricValue(metric, price)}`
              }
              onClick={() => setSelectedMetric(metric)}
            >
              <span className={styles.metricLabel}>{cardLabel}</span>
              <span className={styles.metricValue}>
                <span className={styles.metricAmount}>{amount}</span>
                {unit !== "" && <span className={styles.metricUnit}>{unit}</span>}
              </span>
            </button>
          );
        })}
      </div>

      {sidekickFree && (
        <div className={styles.sidekick} data-free="true">
          {t("modelInfo.pricingSidekickFree")}
        </div>
      )}
      {!sidekickFree && sidekick !== undefined && (
        <div className={styles.sidekick} title={fullPricingLines.join("\n")}>
          {t("costSpectrum.sidekickSummary", {
            input: formatUsd(sidekick.input),
            output: formatUsd(sidekick.output),
          })}
        </div>
      )}
    </div>
  );
}
