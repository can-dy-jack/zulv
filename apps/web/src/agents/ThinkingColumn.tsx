import type { AgentModel } from "@zulv/contracts";
import { Check } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Switch } from "../ui/Switch.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { DEFAULT_EFFORT_VARIANT } from "./effort/effortPreferences.ts";
import { EffortSlider } from "./effort/EffortSlider.tsx";
import type { EffortSliderVariant } from "./effort/types.ts";
import { CostSpectrum } from "./CostSpectrum.tsx";
import { availableCostMetrics } from "./costScale.ts";
import { CapabilityIcons, describePricing, modelTranslate } from "./ModelBadges.tsx";
import {
  compactPricingRates,
  formatTokens,
  pricingTierSymbol,
  selectableContextWindows,
  selectableSpeeds,
  selectableThinkingLevels,
  supportsUltracode,
  thinkingLevelLabel,
  thinkingSupport,
} from "./modelInfo.ts";
import styles from "./ThinkingColumn.module.css";

interface ThinkingColumnProps {
  /** 这一列属于哪个模型;选"默认模型"时是 agent 报告的默认模型,不知道就是 undefined。 */
  readonly model: AgentModel | undefined;
  /** 标题:模型的名字。 */
  readonly modelLabel: string;
  /** 这个模型下生效的强度;null = 没选过(agent 的默认)。 */
  readonly level: string | null;
  readonly onPick: (level: string) => void;
  readonly disabled: boolean;
  /** 在列里按 ← 回到模型列表。 */
  readonly onLeave: () => void;
  /** 思考强度控件样式;不传时默认使用垂直推子(verticalFader)。 */
  readonly variant?: EffortSliderVariant | undefined;
  /** 控件主题色(按 多实例色 > 供应商色 > 全局强调色 解析);undefined 时回退到 var(--accent)。 */
  readonly accentColor?: string | undefined;
  /** 上下文大小(模型能选两档以上才显示);`value` 为 null = agent 的默认。不传就没有这一组。 */
  readonly context?: {
    readonly value: number | null;
    readonly onPick: (size: number | null) => void;
  };
  /** Ultracode 开关(模型确定能开才显示)。不传就没有这一组。 */
  readonly ultracode?: {
    readonly value: boolean;
    readonly onChange: (on: boolean) => void;
  };
  /** 速度档(模型能选两档以上才显示);`value` 为 null = 不去动 agent 自己的设置。不传就没有这一组。 */
  readonly speed?: {
    readonly value: string | null;
    readonly onPick: (speed: string | null) => void;
  };
  /** 当前 Provider 下的全部模型(用来算价格条的对数刻度范围)。 */
  readonly scaleModels?: ReadonlyArray<AgentModel> | undefined;
}

/** ↑↓ 在上下文选项间移动,← 回到模型列表(未被滑块消费时)。 */
function moveBetweenLevels(event: KeyboardEvent<HTMLElement>, onLeave: () => void) {
  if (event.defaultPrevented) return;
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    event.stopPropagation();
    return onLeave();
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-thinking-level]:not(:disabled)"),
  );
  const index = rows.findIndex((row) => row === document.activeElement);
  if (index < 0) return;
  const next =
    rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
}

/**
 * 模型选择浮层右边的一列:列出选中模型的思考强度档位,
 * 选一档就生效。模型没有可选的强度、或还不知道,列里说明原因而不是消失,浮层才不会忽宽忽窄。
 */
export function ThinkingColumn({
  model,
  modelLabel,
  level,
  onPick,
  disabled,
  onLeave,
  variant = DEFAULT_EFFORT_VARIANT,
  accentColor,
  context,
  ultracode,
  speed,
  scaleModels,
}: ThinkingColumnProps) {
  const { t } = useTranslation();
  const support = thinkingSupport(model);
  const levels = selectableThinkingLevels(model);
  // 没选过时"默认"提示代表它;选过之后才保留 agent 自带的 "default" 档以便回退
  const rows = levels.filter((entry) => entry.id !== "default" || level !== null);
  const sliderOptions = rows.map((entry) => ({
    id: entry.id,
    label: thinkingLevelLabel(entry, t),
    ...(entry.description === undefined ? {} : { description: entry.description }),
  }));
  const defaultBadge =
    level === null ? (
      <div className={styles.defaultBadge} data-thinking-default="true">
        <span className={styles.defaultLabel}>{t("thinking.default")}</span>
        <Check size={12} strokeWidth={2} className={styles.check} aria-hidden />
      </div>
    ) : null;

  const hasCostSpectrum = availableCostMetrics(model).length > 0;
  const pricingLines = describePricing(model, modelTranslate(t));
  // 有数值单价或免费时在底部显示完整的渐变价格条;只有档位没有数值时退回标题下的一行微标
  const pricingSummary =
    hasCostSpectrum || model === undefined
      ? null
      : (() => {
          const rates = compactPricingRates(model);
          if (rates === null) return null;
          const tier = model.pricing?.tier;
          return tier !== undefined && rates !== pricingTierSymbol(tier)
            ? `${pricingTierSymbol(tier)} · ${rates}`
            : rates;
        })();
  const pricingBadge =
    pricingSummary === null ? null : (
      <span
        className={styles.pricing}
        data-cost-tier={model?.free === true ? "free" : model?.pricing?.tier}
        data-model-pricing
      >
        {pricingSummary}
      </span>
    );

  return (
    <div
      className={styles.root}
      data-thinking-column
      onKeyDown={(event) => moveBetweenLevels(event, onLeave)}
    >
      <div className={styles.header} title={modelLabel}>
        <div className={styles.titleRow}>
          <span className={styles.model}>{modelLabel}</span>
          <CapabilityIcons model={model} />
        </div>
        {pricingBadge !== null &&
          (pricingLines.length > 0 ? (
            <Tooltip side="right" sideOffset={8} delayDuration={250} trigger={pricingBadge}>
              <div className={styles.pricingTip}>
                {pricingLines.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            </Tooltip>
          ) : (
            pricingBadge
          ))}
      </div>
      {support !== "levels" ? (
        <div className={styles.note} data-thinking-note={support}>
          {support === "none" ? t("thinking.none") : t("thinking.unknown")}
        </div>
      ) : (
        <div className={styles.sliderWrap}>
          {defaultBadge !== null && (
            <Tooltip side="right" sideOffset={8} delayDuration={300} trigger={defaultBadge}>
              {t("thinking.defaultDetail")}
            </Tooltip>
          )}
          <EffortSlider
            variant={variant}
            options={sliderOptions}
            value={level ?? ""}
            onChange={onPick}
            disabled={disabled}
            accentColor={accentColor}
            compact
            ariaLabel={t("thinking.pick")}
          />
        </div>
      )}
      {ultracode !== undefined && supportsUltracode(model) && (
        <UltracodeGroup disabled={disabled} {...ultracode} />
      )}
      {speed !== undefined && <SpeedGroup model={model} disabled={disabled} {...speed} />}
      {context !== undefined && <ContextGroup model={model} disabled={disabled} {...context} />}
      {hasCostSpectrum && (
        <CostSpectrum
          model={model}
          scaleModels={scaleModels}
          showEffortHint={support === "levels"}
        />
      )}
    </div>
  );
}

/** Ultracode:和强度是两个独立的维度(不是强度的一档),所以是强度下面单独的一行开关。 */
function UltracodeGroup({
  value,
  onChange,
  disabled,
}: {
  readonly value: boolean;
  readonly onChange: (on: boolean) => void;
  readonly disabled: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className={styles.switchRow} data-ultracode>
      <span className={styles.switchText}>{t("ultracode.title")}</span>
      <Switch
        size="sm"
        checked={value}
        onCheckedChange={onChange}
        disabled={disabled}
        aria-label={t("ultracode.title")}
      />
    </div>
  );
}

/**
 * 速度档:只属于选中的模型。两档(标准 + 一档更快,如 grok 的 Standard/Fast)时渲染成和 Ultracode
 * 一样的单行开关——打开就是更快的那档、关掉显式切回标准档,比列表省空间;三档以上才用列表(Codex)。
 * "默认(不去动 agent自己的设置)"只在列表里有,开关关掉就是显式的标准档。
 */
function SpeedGroup({
  model,
  value,
  onPick,
  disabled,
}: {
  readonly model: AgentModel | undefined;
  readonly value: string | null;
  readonly onPick: (speed: string | null) => void;
  readonly disabled: boolean;
}) {
  const { t } = useTranslation();
  const speeds = selectableSpeeds(model);
  if (speeds.length === 0) return null;
  const current = value !== null && speeds.some((entry) => entry.id === value) ? value : null;
  if (speeds.length === 2) {
    // 第一档是标准速度,第二档就是"打开"的那档
    const standard = speeds[0]!;
    const faster = speeds[1]!;
    const label = faster.name ?? faster.id;
    return (
      <div className={styles.switchRow} data-speeds-toggle>
        <span className={styles.switchText}>{label}</span>
        <Switch
          size="sm"
          checked={current === faster.id}
          onCheckedChange={(next) => onPick(next ? faster.id : standard.id)}
          disabled={disabled}
          aria-label={label}
        />
      </div>
    );
  }
  return (
    <>
      <div className={`${styles.header} ${styles.subHeader}`}>
        <span className={styles.heading}>{t("speed.pick")}</span>
      </div>
      <div
        role="radiogroup"
        aria-label={t("speed.pick")}
        className={`${styles.list} ${styles.contextList}`}
        data-speeds
      >
        <Row
          label={t("speed.default")}
          hint={t("speed.defaultDetail")}
          selected={current === null}
          tabStop={current === null}
          disabled={disabled}
          onPick={() => current !== null && onPick(null)}
        />
        {speeds.map((entry) => (
          <Row
            key={entry.id}
            label={entry.name ?? entry.id}
            hint={entry.description}
            selected={entry.id === current}
            tabStop={entry.id === current}
            disabled={disabled}
            onPick={() => entry.id !== current && onPick(entry.id)}
          />
        ))}
      </div>
    </>
  );
}

/** 上下文大小(例如 Claude 的 200K / 1M):和强度一样只属于选中的模型,选一档就生效。 */
function ContextGroup({
  model,
  value,
  onPick,
  disabled,
}: {
  readonly model: AgentModel | undefined;
  readonly value: number | null;
  readonly onPick: (size: number | null) => void;
  readonly disabled: boolean;
}) {
  const { t } = useTranslation();
  const sizes = selectableContextWindows(model);
  if (sizes.length === 0) return null;
  const current = value !== null && sizes.includes(value) ? value : null;
  return (
    <>
      <div className={`${styles.header} ${styles.subHeader}`}>
        <span className={styles.heading}>{t("contextWindow.pick")}</span>
      </div>
      <div
        role="radiogroup"
        aria-label={t("contextWindow.pick")}
        className={`${styles.list} ${styles.contextList}`}
        data-context-windows
      >
        <Row
          label={t("contextWindow.default")}
          hint={t("contextWindow.defaultDetail")}
          selected={current === null}
          tabStop={current === null}
          disabled={disabled}
          onPick={() => current !== null && onPick(null)}
        />
        {sizes.map((size) => (
          <Row
            key={size}
            label={formatTokens(size)}
            hint={undefined}
            selected={size === current}
            tabStop={size === current}
            disabled={disabled}
            onPick={() => size !== current && onPick(size)}
          />
        ))}
      </div>
    </>
  );
}

function Row({
  label,
  hint,
  selected,
  tabStop,
  disabled,
  onPick,
}: {
  readonly label: string;
  readonly hint: string | undefined;
  readonly selected: boolean;
  readonly tabStop: boolean;
  readonly disabled: boolean;
  readonly onPick: () => void;
}) {
  const row = (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className={styles.row}
      disabled={disabled}
      tabIndex={tabStop ? 0 : -1}
      data-thinking-level={label}
      onClick={onPick}
    >
      <span className={styles.label}>{label}</span>
      {selected && <Check size={14} strokeWidth={2} className={styles.check} aria-hidden />}
    </button>
  );
  return hint === undefined || hint === "" ? (
    row
  ) : (
    <Tooltip side="right" sideOffset={8} delayDuration={300} trigger={row}>
      {hint}
    </Tooltip>
  );
}
