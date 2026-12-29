import type { ContextUsage, ThreadStats } from "@zulv/contracts";
import { ChevronRight, RefreshCw } from "lucide-react";
import { Children, useEffect, type CSSProperties, type ReactNode } from "react";
import { formatTokens } from "../agents/modelInfo.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { i18n, useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { TruncatedText } from "../ui/TruncatedText.tsx";
import { formatPercent, formatUsd } from "../usage/usageFormat.ts";
import { contextLevel } from "../composer/contextUsage.ts";
import {
  contextView,
  formatCredits,
  formatDuration,
  hasCost,
  hasTiming,
  timeSegments,
  tokenSegments,
  type TimePart,
  type TokenPart,
} from "./usageView.ts";
import {
  threadViewPrefsController,
  useThreadViewPrefs,
  type UsageBlock,
} from "./threadViewPrefs.ts";
import styles from "./ThreadUsage.module.css";

export interface ThreadUsageProps {
  readonly stats: ThreadStats | null;
  /** 当前会话的上下文用量(`thread.context`)。 */
  readonly context: ContextUsage | undefined;
  /** 用量还没报上来时的窗口大小(线程选的或模型能力里的)。 */
  readonly windowSize: number | null;
  /** 有回合在跑:不去探测上下文构成。 */
  readonly running: boolean;
  readonly onInspect: () => void;
  readonly inspecting: boolean;
}

const TOKEN_COLORS: Record<TokenPart, string> = {
  cacheRead: "var(--chart-1)",
  cacheWrite: "var(--chart-2)",
  input: "var(--chart-3)",
  output: "var(--chart-4)",
};

const TIME_COLORS: Record<TimePart, string> = {
  model: "var(--chart-1)",
  tool: "var(--chart-3)",
  wait: "var(--chart-5)",
};

const swatch = (color: string): CSSProperties => ({ "--swatch": color }) as CSSProperties;

/**
 * 对话详情里的"上下文与用量":上下文(当前会话,Claude 有各部分占比)、Token、费用、统计(本对话)。
 * 没有的数据整行不出,不画 0;后三块可以收起(记在 `threadViewPrefs.usageCollapsed`)。
 */
export function ThreadUsage({
  stats,
  context,
  windowSize,
  running,
  onInspect,
  inspecting,
}: ThreadUsageProps) {
  const { t } = useTranslation();
  const { formatRelativeTime, formatDate } = useDateTimeFormat();
  const locale = i18n.language;
  const view = contextView(context, stats?.breakdown.data ?? null, windowSize);
  const breakdown = stats?.breakdown;
  const canInspect = breakdown?.supported === true;
  const stale = breakdown?.stale === true;

  // 看得见、能探、结果过期、没有回合在跑:读一次各部分占比(服务端还会节流)
  useEffect(() => {
    if (canInspect && stale && !running && !inspecting) onInspect();
    // onInspect 跟着线程变,inspecting 只用来防重入
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canInspect, stale, running]);

  const tokens = stats?.tokens;
  const cost = stats?.cost;
  const creditsText = stats === null ? null : formatCredits(stats.credits.total, locale);
  const creditTurns = stats === null ? 0 : Object.keys(stats.credits.byRun).length;
  const activity = stats?.activity;
  const tokenParts = tokens === undefined ? [] : tokenSegments(tokens);
  const timeParts = activity === undefined ? [] : timeSegments(activity);
  const level = contextLevel(view?.percent ?? null);

  return (
    <div className={styles.usage} data-thread-usage>
      {view !== null && (
        <Block
          title={t("thread.details.usage.context")}
          value={
            <>
              {view.estimated ? "≈" : ""}
              {formatTokens(view.used)}
              {view.size === null ? "" : ` / ${formatTokens(view.size)}`}
            </>
          }
          action={
            canInspect && !running ? (
              <Button
                variant="ghost"
                size="xs"
                icon
                aria-label={t("thread.details.usage.refresh")}
                title={t("thread.details.usage.refresh")}
                disabled={inspecting}
                data-inspect-context
                onClick={onInspect}
              >
                <RefreshCw
                  size={11}
                  strokeWidth={1.75}
                  className={inspecting ? styles.spin : undefined}
                  aria-hidden
                />
              </Button>
            ) : undefined
          }
        >
          {view.categories !== null ? (
            <>
              <div className={styles.bar} aria-hidden>
                {view.categories.map((category, index) => (
                  <span
                    key={`${category.key ?? category.label}-${index}`}
                    className={styles.segment}
                    style={{ width: `${category.share * 100}%`, background: category.color }}
                  />
                ))}
                <span className={styles.spacer} />
                {view.reserved !== null && view.size !== null && view.size > 0 && (
                  <span
                    className={styles.reserved}
                    style={{ width: `${(view.reserved / view.size) * 100}%` }}
                  />
                )}
              </div>
              <ul className={styles.legend} data-context-breakdown>
                {view.categories.map((category, index) => (
                  <li
                    key={`${category.key ?? category.label}-${index}`}
                    style={swatch(category.color)}
                  >
                    <TruncatedText
                      className={styles.legendLabel}
                      text={
                        category.key === null
                          ? category.label
                          : t(`context.category.${category.key}`)
                      }
                    />
                    <span className={styles.numeric}>{formatTokens(category.tokens)}</span>
                  </li>
                ))}
                {view.size !== null && (
                  <li style={swatch("var(--bg-active)")}>
                    <span className={styles.legendLabel}>{t("thread.details.usage.free")}</span>
                    <span className={styles.numeric}>
                      {formatTokens(Math.max(0, view.size - view.used - (view.reserved ?? 0)))}
                    </span>
                  </li>
                )}
                {view.reserved !== null && (
                  <li style={swatch("var(--border-strong)")}>
                    <span className={styles.legendLabel}>{t("thread.details.usage.reserved")}</span>
                    <span className={styles.numeric}>{formatTokens(view.reserved)}</span>
                  </li>
                )}
              </ul>
            </>
          ) : (
            <>
              {view.percent !== null && (
                <div className={styles.bar} aria-hidden>
                  <span
                    className={styles.fill}
                    data-level={level}
                    style={{ width: `${view.percent}%` }}
                  />
                </div>
              )}
            </>
          )}
          {view.deferred !== null && (
            <div className={styles.note}>
              {t("thread.details.usage.deferred", { tokens: formatTokens(view.deferred) })}
            </div>
          )}
          {view.estimated && <div className={styles.note}>{t("context.estimated")}</div>}
          {view.measuredAt !== null ? (
            <div className={styles.note}>
              {t("thread.details.usage.measured", { time: formatRelativeTime(view.measuredAt) })}
            </div>
          ) : (
            canInspect &&
            running && <div className={styles.note}>{t("thread.details.usage.breakdownLater")}</div>
          )}
        </Block>
      )}

      {tokens !== undefined &&
        activity !== undefined &&
        activity.turns + activity.agentTurns > 0 && (
          <Block
            {...(tokens.turnsCounted > 0 ? { id: "tokens" as const } : {})}
            title={
              <>
                {t("thread.details.usage.tokens")}
                {tokens.turnsCounted > 0 && (
                  <span className={styles.titleValue}>{formatTokens(tokens.total)}</span>
                )}
              </>
            }
            value={
              tokens.cacheHitRate === null
                ? undefined
                : t("thread.details.usage.cacheHit", {
                    percent: formatPercent(tokens.cacheHitRate, locale),
                  })
            }
          >
            {tokens.turnsCounted === 0 ? (
              <div className={styles.note}>{t("thread.details.usage.noTokens")}</div>
            ) : (
              <>
                <div className={styles.bar} aria-hidden>
                  {tokenParts.map((part) => (
                    <span
                      key={part.key}
                      className={styles.segment}
                      style={{ width: `${part.share * 100}%`, background: TOKEN_COLORS[part.key] }}
                    />
                  ))}
                </div>
                <ul className={styles.legend}>
                  {tokenParts.map((part) => (
                    <li key={part.key} style={swatch(TOKEN_COLORS[part.key])}>
                      <span className={styles.legendLabel}>
                        {t(`thread.details.usage.part.${part.key}`)}
                      </span>
                      <span className={styles.numeric}>{formatTokens(part.tokens)}</span>
                    </li>
                  ))}
                </ul>
                {tokens.byModel.length > 1 && (
                  <ul className={styles.models}>
                    {tokens.byModel.map((entry) => (
                      <li key={entry.model ?? ""}>
                        <TruncatedText
                          className={styles.legendLabel}
                          text={entry.model ?? t("thread.details.usage.unknownModel")}
                        />
                        <span className={styles.numeric}>{formatTokens(entry.total)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </Block>
        )}

      {cost !== undefined && hasCost(cost) && (
        <Block
          {...(cost.source === "mixed" || cost.unpricedTokens > 0 ? { id: "cost" as const } : {})}
          title={t("thread.details.usage.cost")}
          hint={t("thread.details.usage.costHint")}
          value={
            cost.source === null ? undefined : (
              <>
                <span className={styles.badge}>
                  {t(`thread.details.usage.source.${cost.source}`)}
                </span>
                {cost.source === "reported" ? "" : "≈ "}
                {formatUsd(cost.totalUsd, locale)}
              </>
            )
          }
        >
          {cost.source === "mixed" && (
            <div className={styles.line}>
              {t("thread.details.usage.costSplit", {
                reported: formatUsd(cost.reportedUsd, locale),
                estimated: formatUsd(cost.estimatedUsd, locale),
              })}
            </div>
          )}
          {cost.unpricedTokens > 0 && (
            <div className={styles.note}>
              {t("thread.details.usage.unpriced", { tokens: formatTokens(cost.unpricedTokens) })}
            </div>
          )}
        </Block>
      )}

      {creditsText !== null && (
        <Block
          title={t("thread.details.usage.credits")}
          hint={t("thread.details.usage.creditsHint")}
          value={t("thread.details.usage.creditsValue", { credits: creditsText })}
        >
          <div className={styles.line} data-thread-credits>
            {t("thread.details.usage.creditsTurns", { count: creditTurns })}
          </div>
        </Block>
      )}

      {activity !== undefined && activity.turns + activity.agentTurns > 0 && (
        <Block
          id="activity"
          title={t("thread.details.usage.activity")}
          {...(activity.outputTps === null ? {} : { hint: t("thread.details.usage.speedHint") })}
          value={
            activity.outputTps === null
              ? undefined
              : t("thread.details.usage.speed", {
                  value: new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(
                    activity.outputTps,
                  ),
                })
          }
        >
          <div className={styles.line}>
            {[
              t("thread.details.usage.turns", { value: activity.turns }),
              activity.agentTurns > 0
                ? t("thread.details.usage.agentTurns", { value: activity.agentTurns })
                : null,
              hasTiming(activity)
                ? t("thread.details.usage.toolCalls", { value: activity.toolCalls })
                : null,
              activity.compactions > 0
                ? t("thread.details.usage.compactions", { value: activity.compactions })
                : null,
            ]
              .filter((part) => part !== null)
              .join(" · ")}
          </div>
          {timeParts.length > 0 && (
            <>
              <div className={styles.bar} aria-hidden>
                {timeParts.map((part) => (
                  <span
                    key={part.key}
                    className={styles.segment}
                    style={{ width: `${part.share * 100}%`, background: TIME_COLORS[part.key] }}
                  />
                ))}
              </div>
              <ul className={styles.legend}>
                {timeParts.map((part) => (
                  <li key={part.key} style={swatch(TIME_COLORS[part.key])}>
                    <span className={styles.legendLabel}>
                      {t(`thread.details.usage.time.${part.key}`)}
                    </span>
                    <span className={styles.numeric}>{formatDuration(part.tokens)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {hasTiming(activity) &&
            activity.measuredSince !== null &&
            activity.measuredTurns < activity.finishedTurns && (
              <div className={styles.note}>
                {t("thread.details.usage.partial", {
                  value: activity.measuredTurns,
                  date: formatDate(activity.measuredSince),
                })}
              </div>
            )}
        </Block>
      )}
    </div>
  );
}

const hasContent = (children: ReactNode): boolean => Children.toArray(children).length > 0;

/** 一块:标题 + 右边的主数字;给了 `id` 就能收起;没有内容就只有标题行。 */
function Block({
  id,
  title,
  value,
  hint,
  action,
  children,
}: {
  readonly id?: UsageBlock;
  readonly title: ReactNode;
  readonly value?: ReactNode;
  readonly hint?: string;
  readonly action?: ReactNode;
  readonly children?: ReactNode;
}) {
  const prefs = useThreadViewPrefs();
  const open = id === undefined || !prefs.usageCollapsed.includes(id);
  const head = (
    <>
      {id !== undefined && (
        <ChevronRight size={12} strokeWidth={1.75} className={styles.chevron} aria-hidden />
      )}
      <span className={styles.blockTitle}>{title}</span>
      {value !== undefined && <span className={styles.blockValue}>{value}</span>}
    </>
  );
  return (
    <section
      className={styles.block}
      data-usage-block={id ?? "context"}
      data-open={open || undefined}
    >
      <div className={styles.blockHead} title={hint}>
        {id === undefined ? (
          <div className={styles.blockToggle}>{head}</div>
        ) : (
          <button
            type="button"
            className={styles.blockToggle}
            aria-expanded={open}
            onClick={() => threadViewPrefsController.setUsageBlockOpen(id, !open)}
          >
            {head}
          </button>
        )}
        {action}
      </div>
      {open && hasContent(children) && <div className={styles.blockBody}>{children}</div>}
    </section>
  );
}
