import type { ContextUsage, ThreadStats, TurnItem } from "@zulv/contracts";
import { FoldVertical } from "lucide-react";
import { useEffect, useState, type CSSProperties } from "react";
import { formatTokens } from "../agents/modelInfo.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { i18n, useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Popover } from "../ui/Popover.tsx";
import { TruncatedText } from "../ui/TruncatedText.tsx";
import { contextView } from "../thread/usageView.ts";
import { formatPercent, formatUsd } from "../usage/usageFormat.ts";
import { contextLevel, contextPercent, type compactState } from "./contextUsage.ts";
import styles from "./ContextMeter.module.css";

interface ContextMeterProps {
  /** 当前会话的用量;不知道就是 undefined。 */
  readonly context: ContextUsage | undefined;
  /** 本对话的 token 和费用(对话详情同一份);还没拿到是 null。 */
  readonly stats: ThreadStats | null;
  /** 用量还没报上来时显示的窗口大小(线程选的,或模型能力里的);不知道是 null。 */
  readonly windowSize: number | null;
  readonly state: ReturnType<typeof compactState>;
  readonly canWrite: boolean;
  readonly lastCompaction: TurnItem | undefined;
  /** 兜底自动压缩的阈值;0 = 关;null = 不知道(没有 admin 权限读不到服务端设置)。 */
  readonly autoCompactPercent: number | null;
  readonly onCompact: (instructions: string) => void;
  readonly running: boolean;
  readonly inspecting: boolean;
  /** 让 agent 报一次上下文构成。 */
  readonly onInspect: () => void;
}

const RING_RADIUS = 5.75;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const GAUGE_RADIUS = 17;
const GAUGE_CIRCUMFERENCE = 2 * Math.PI * GAUGE_RADIUS;

/**
 * 输入框底栏的上下文用量:精密进度圆环 + 百分比,80% 起变黄、90% 起变红;点开是紧凑信息卡,
 * 包含环形读数、分类构成(agent 给了才有)、本对话用量指标、自动压缩状态和"压缩上下文",完整明细在对话详情里。
 */
export function ContextMeter({
  context,
  stats,
  windowSize,
  state,
  canWrite,
  lastCompaction,
  autoCompactPercent,
  onCompact,
  running,
  inspecting,
  onInspect,
}: ContextMeterProps) {
  const { t } = useTranslation();
  const { formatRelativeTime } = useDateTimeFormat();
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [instructions, setInstructions] = useState("");
  const percent = contextPercent(context);
  const level = contextLevel(percent);
  const known = context !== undefined;
  const size = context?.size ?? windowSize;
  const estimated = context?.estimated === true;
  const used = known ? `${estimated ? "≈" : ""}${formatTokens(context.used)}` : null;
  const summary =
    used === null
      ? t("context.unknown")
      : size === null
        ? t("context.usedOnly", { used })
        : t("context.usage", { used, size: formatTokens(size), percent: percent ?? 0 });
  const tokens = stats !== null && stats.tokens.turnsCounted > 0 ? stats.tokens : null;
  const cost = stats?.cost.source == null ? null : stats.cost;
  const metrics = [
    tokens === null ? null : { key: "tokens", value: formatTokens(tokens.total), label: "tokens" },
    cost === null
      ? null
      : {
          key: "cost",
          value: `${cost.source === "reported" ? "" : "≈"}${formatUsd(cost.totalUsd, i18n.language)}`,
          label: t("context.chipCost"),
        },
    tokens?.cacheHitRate == null
      ? null
      : {
          key: "hit",
          value: formatPercent(tokens.cacheHitRate, i18n.language),
          label: t("context.chipHit"),
        },
  ].filter((metric) => metric !== null);
  const view = contextView(context, stats?.breakdown.data ?? null, windowSize);
  const categories = view?.categories;
  const reservedShare =
    view?.reserved != null && size != null && size > 0 ? (view.reserved / size) * 100 : null;
  // 和对话详情同一条规则:看得见、能探、结果过期、没有回合在跑才读一次(服务端还会节流)
  const shouldInspect =
    open && stats?.breakdown.supported === true && stats.breakdown.stale && !running;
  useEffect(() => {
    if (shouldInspect && !inspecting) onInspect();
    // onInspect 跟着线程变,inspecting 只用来防重入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldInspect]);
  const auto =
    context?.autoCompacts === true
      ? t("context.autoNative")
      : autoCompactPercent === null
        ? t("context.autoFallbackUnknown")
        : autoCompactPercent === 0
          ? t("context.autoOff")
          : t("context.autoFallback", { percent: autoCompactPercent });
  const autoState =
    context?.autoCompacts === true || (autoCompactPercent ?? 0) > 0
      ? "on"
      : autoCompactPercent === 0
        ? "off"
        : "unknown";
  const compact = () => {
    onCompact(instructions.trim());
    setInstructions("");
    setConfirming(false);
  };
  const disabled = state === "empty" || state === "pending";
  const busyNote =
    state === "pending"
      ? t("context.compactPending")
      : state === "queue"
        ? t("context.compactQueue")
        : state === "empty"
          ? t("context.compactNothing")
          : null;

  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side="top"
        align="end"
        className={styles.popover ?? ""}
        trigger={
          <Button
            variant="ghost"
            size="sm"
            icon={percent === null}
            className={styles.trigger}
            aria-label={t("context.label")}
            title={`${t("context.label")}: ${summary}`}
            data-context-meter
            data-level={level}
          >
            <Ring percent={percent} level={level} size={15} />
            {percent !== null && (
              <span className={styles.triggerPercent}>
                {estimated ? "≈" : ""}
                {percent}%
              </span>
            )}
          </Button>
        }
      >
        <div className={styles.body} data-level={level} data-context-popover>
          <div className={styles.main}>
            <div className={styles.header}>
              <span className={styles.title}>{t("context.label")}</span>
              {percent !== null && (
                <span className={styles.remaining} data-level={level}>
                  {t("context.left", { percent: 100 - percent })}
                </span>
              )}
            </div>
            <div className={styles.hero}>
              <GaugeRing percent={percent} level={level} />
              <div className={styles.heroInfo}>
                {percent !== null ? (
                  <>
                    <div className={styles.percentValue} data-level={level}>
                      {estimated ? "≈" : ""}
                      {percent}%
                    </div>
                    {used !== null && size !== null && (
                      <div className={styles.tokenLine}>
                        <span className={styles.usedValue}>{used}</span>
                        <span className={styles.sizeValue}> / {formatTokens(size)} tokens</span>
                      </div>
                    )}
                  </>
                ) : (
                  <div className={styles.unknownSummary}>{summary}</div>
                )}
              </div>
            </div>
            {estimated && <div className={styles.note}>{t("context.estimated")}</div>}
            {categories != null && (
              <div className={styles.breakdown}>
                <div className={styles.bar} aria-hidden>
                  {categories.map((category, index) => (
                    <span
                      key={`${category.key ?? category.label}-${index}`}
                      className={styles.segment}
                      style={{ width: `${category.share * 100}%`, background: category.color }}
                    />
                  ))}
                  {reservedShare !== null && (
                    <>
                      <span className={styles.spacer} />
                      <span className={styles.reserved} style={{ width: `${reservedShare}%` }} />
                    </>
                  )}
                </div>
                <ul className={styles.legend}>
                  {categories.map((category, index) => (
                    <li
                      key={`${category.key ?? category.label}-${index}`}
                      style={{ "--swatch": category.color } as CSSProperties}
                    >
                      <TruncatedText
                        className={styles.legendLabel}
                        text={
                          category.key === null
                            ? category.label
                            : t(`context.category.${category.key}`)
                        }
                      />
                      <span className={styles.legendValue}>{formatTokens(category.tokens)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {metrics.length > 0 && (
              <div className={styles.metricsSection}>
                <div className={styles.sectionLabel}>{t("context.thisThread")}</div>
                <div
                  className={styles.metrics}
                  aria-label={t("context.thisThread")}
                  role="group"
                  data-thread-usage-summary
                >
                  {metrics.map((metric) => (
                    <div key={metric.key} className={styles.metric} data-kind={metric.key}>
                      <span className={styles.metricValue}>{metric.value}</span>
                      <span className={styles.metricLabel}>{metric.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
          <div className={styles.footer}>
            <div className={styles.auto} data-auto={autoState}>
              <span className={styles.dot} aria-hidden />
              <div className={styles.autoText}>
                <span>{auto}</span>
                {lastCompaction !== undefined && lastCompaction.status === "completed" && (
                  <span className={styles.lastCompaction}>
                    {t("context.lastCompaction", {
                      time: formatRelativeTime(lastCompaction.updatedAt),
                    })}
                  </span>
                )}
              </div>
            </div>
            {canWrite && (
              <div className={styles.compact}>
                {busyNote !== null && <span className={styles.note}>{busyNote}</span>}
                <Button
                  variant={level === "ok" ? "outline" : "primary"}
                  size="sm"
                  className={styles.compactButton}
                  disabled={disabled}
                  data-compact-button
                  onClick={() => {
                    setOpen(false);
                    setConfirming(true);
                  }}
                >
                  <FoldVertical size={13} strokeWidth={1.75} aria-hidden />
                  {t("context.compact")}
                </Button>
              </div>
            )}
          </div>
        </div>
      </Popover>
      <Dialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("context.compact")}
        description={
          context?.nativeCompaction === false ? t("context.fallbackHint") : t("context.compactHint")
        }
      >
        <textarea
          className={styles.instructions}
          rows={3}
          value={instructions}
          placeholder={t("context.instructionsPlaceholder")}
          aria-label={t("context.instructions")}
          data-compact-instructions
          onChange={(event) => setInstructions(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              compact();
            }
          }}
        />
        <div className={styles.dialogActions}>
          <Button onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
          <Button variant="primary" disabled={disabled} data-compact-confirm onClick={compact}>
            {t("context.compact")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}

/** 浮层里的 42px 精密进度环;`percent` 为 null 是还不知道用量(虚线)。 */
function GaugeRing({
  percent,
  level,
}: {
  readonly percent: number | null;
  readonly level: string;
}) {
  return (
    <svg width={42} height={42} viewBox="0 0 42 42" className={styles.gauge} aria-hidden>
      <circle cx="21" cy="21" r={GAUGE_RADIUS} className={styles.gaugeDisc} />
      <circle
        cx="21"
        cy="21"
        r={GAUGE_RADIUS}
        className={styles.gaugeTrack}
        data-unknown={percent === null || undefined}
      />
      {percent !== null && percent > 0 && (
        <circle
          cx="21"
          cy="21"
          r={GAUGE_RADIUS}
          className={styles.gaugeProgress}
          data-level={level}
          strokeDasharray={`${(percent / 100) * GAUGE_CIRCUMFERENCE} ${GAUGE_CIRCUMFERENCE}`}
          transform="rotate(-90 21 21)"
        />
      )}
    </svg>
  );
}

/** 精密小圆环(输入框底栏 15px / 对话详情收起胶囊 12px);`percent` 为 null 是还不知道用量(虚线)。 */
export function Ring({
  percent,
  level,
  size = 16,
}: {
  readonly percent: number | null;
  readonly level: string;
  readonly size?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" className={styles.ring} aria-hidden>
      <circle
        cx="8"
        cy="8"
        r={RING_RADIUS}
        className={styles.track}
        data-unknown={percent === null || undefined}
      />
      {percent !== null && percent > 0 && (
        <circle
          cx="8"
          cy="8"
          r={RING_RADIUS}
          className={styles.progress}
          data-level={level}
          strokeDasharray={`${(percent / 100) * RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}
