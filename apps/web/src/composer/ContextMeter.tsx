import type { ContextUsage, TurnItem } from "@zulv/contracts";
import { useState } from "react";
import { formatTokens } from "../agents/modelInfo.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { i18n, useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";
import {
  cacheHitRate,
  contextLevel,
  contextPercent,
  WARN_PERCENT,
  type compactState,
} from "./contextUsage.ts";
import styles from "./ContextMeter.module.css";

interface ContextMeterProps {
  /** 当前会话的用量;不知道就是 undefined。 */
  readonly context: ContextUsage | undefined;
  /** 用量还没报上来时显示的窗口大小(线程选的,或模型能力里的);不知道是 null。 */
  readonly windowSize: number | null;
  readonly state: ReturnType<typeof compactState>;
  readonly canWrite: boolean;
  readonly lastCompaction: TurnItem | undefined;
  /** 兜底自动压缩的阈值;0 = 关;null = 不知道(没有 admin 权限读不到服务端设置)。 */
  readonly autoCompactPercent: number | null;
  readonly onCompact: (instructions: string) => void;
}

const RADIUS = 6;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/**
 * 输入框底栏的上下文用量(照 Cursor / Zed):小圆环按已用比例填充,80% 起变黄、90% 起变红并写出剩余;
 * 点开是详情和"压缩上下文"。
 */
export function ContextMeter({
  context,
  windowSize,
  state,
  canWrite,
  lastCompaction,
  autoCompactPercent,
  onCompact,
}: ContextMeterProps) {
  const { t } = useTranslation();
  const { formatRelativeTime } = useDateTimeFormat();
  const [open, setOpen] = useState(false);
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
  const hit = cacheHitRate(context);
  const auto =
    context?.autoCompacts === true
      ? t("context.autoNative")
      : autoCompactPercent === null
        ? t("context.autoFallbackUnknown")
        : autoCompactPercent === 0
          ? t("context.autoOff")
          : t("context.autoFallback", { percent: autoCompactPercent });
  const compact = () => {
    onCompact(instructions.trim());
    setInstructions("");
    setOpen(false);
  };
  const busyNote =
    state === "pending"
      ? t("context.compactPending")
      : state === "queue"
        ? t("context.compactQueue")
        : state === "empty"
          ? t("context.compactNothing")
          : null;

  return (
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
          className={styles.trigger}
          aria-label={t("context.label")}
          title={`${t("context.label")}: ${summary}`}
          data-context-meter
          data-level={level}
        >
          <Ring percent={known ? (percent ?? 0) : null} level={level} />
          {percent !== null && percent >= WARN_PERCENT && (
            <span className={styles.left} data-level={level}>
              {t("context.left", { percent: 100 - percent })}
            </span>
          )}
        </Button>
      }
    >
      <div className={styles.body} data-context-popover>
        <div className={styles.header}>
          <span className={styles.title}>{t("context.label")}</span>
          {percent !== null && (
            <span className={styles.percent} data-level={level}>
              {estimated ? "≈" : ""}
              {percent}%
            </span>
          )}
        </div>
        {percent !== null && (
          <div className={styles.bar} aria-hidden>
            <div className={styles.fill} data-level={level} style={{ width: `${percent}%` }} />
          </div>
        )}
        <div className={styles.line}>{summary}</div>
        {estimated && <div className={styles.note}>{t("context.estimated")}</div>}
        {context?.cost !== undefined && (
          <div className={styles.note}>
            {t("context.cost", {
              cost: new Intl.NumberFormat(i18n.language, {
                style: "currency",
                currency: context.cost.currency,
                maximumFractionDigits: 4,
              }).format(context.cost.amount),
            })}
          </div>
        )}
        {hit !== null && (
          <div className={styles.note} data-cache-hit>
            {t("context.cacheHit", {
              percent: hit.percent,
              read: formatTokens(hit.read),
              total: formatTokens(hit.total),
            })}
          </div>
        )}
        <div className={styles.note}>{auto}</div>
        {lastCompaction !== undefined && lastCompaction.status === "completed" && (
          <div className={styles.note}>
            {t("context.lastCompaction", { time: formatRelativeTime(lastCompaction.updatedAt) })}
          </div>
        )}
        {canWrite && (
          <div className={styles.compact}>
            {state !== "empty" && state !== "pending" && (
              <textarea
                className={styles.instructions}
                rows={2}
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
            )}
            <div className={styles.footer}>
              <span className={styles.note}>
                {busyNote ??
                  (context?.nativeCompaction === false
                    ? t("context.fallbackHint")
                    : t("context.compactHint"))}
              </span>
              <Button
                variant="primary"
                size="sm"
                disabled={state === "empty" || state === "pending"}
                data-compact-button
                onClick={compact}
              >
                {t("context.compact")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Popover>
  );
}

/** 16px 的圆环;`percent` 为 null 是还不知道用量(虚线)。 */
function Ring({ percent, level }: { readonly percent: number | null; readonly level: string }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" className={styles.ring} aria-hidden>
      <circle
        cx="8"
        cy="8"
        r={RADIUS}
        className={styles.track}
        data-unknown={percent === null || undefined}
      />
      {percent !== null && percent > 0 && (
        <circle
          cx="8"
          cy="8"
          r={RADIUS}
          className={styles.progress}
          data-level={level}
          strokeDasharray={`${(percent / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
          transform="rotate(-90 8 8)"
        />
      )}
    </svg>
  );
}
