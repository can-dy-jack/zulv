import type { AgentModel } from "@zulv/contracts";
import { Check } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Tooltip } from "../ui/Tooltip.tsx";
import {
  formatTokens,
  selectableContextWindows,
  selectableThinkingLevels,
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
  /** 上下文大小(模型能选两档以上才显示);`value` 为 null = agent 的默认。不传就没有这一组。 */
  readonly context?: {
    readonly value: number | null;
    readonly onPick: (size: number | null) => void;
  };
}

/** ↑↓ 在档位间移动,← 回到模型列表。 */
function moveBetweenLevels(event: KeyboardEvent<HTMLElement>, onLeave: () => void) {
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
  const next =
    rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1)))];
  if (next === undefined) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
}

/**
 * 模型选择浮层右边的一列(照 Dispatch 的 effort column):列出选中模型的思考强度档位,
 * 选一档就生效。模型没有可选的强度、或还不知道,列里说明原因而不是消失,浮层才不会忽宽忽窄。
 */
export function ThinkingColumn({
  model,
  modelLabel,
  level,
  onPick,
  disabled,
  onLeave,
  context,
}: ThinkingColumnProps) {
  const { t } = useTranslation();
  const support = thinkingSupport(model);
  const levels = selectableThinkingLevels(model);
  // 没选过时"默认"那一行代表它;选过之后才需要有办法回到 agent 自己的默认档
  const rows = levels.filter((entry) => entry.id !== "default" || level !== null);
  const anySelected = level === null || rows.some((entry) => entry.id === level);
  return (
    <div
      className={styles.root}
      data-thinking-column
      onKeyDown={(event) => moveBetweenLevels(event, onLeave)}
    >
      <div className={styles.header} title={modelLabel}>
        <span className={styles.heading}>{t("thinking.pick")}</span>
        <span className={styles.model}>{modelLabel}</span>
      </div>
      {support !== "levels" ? (
        <div className={styles.note} data-thinking-note={support}>
          {support === "none" ? t("thinking.none") : t("thinking.unknown")}
        </div>
      ) : (
        <div role="radiogroup" aria-label={t("thinking.pick")} className={styles.list}>
          {level === null && (
            <Row
              label={t("thinking.default")}
              hint={t("thinking.defaultDetail")}
              selected
              tabStop
              disabled={disabled}
              onPick={() => {}}
            />
          )}
          {rows.map((entry, index) => (
            <Row
              key={entry.id}
              label={thinkingLevelLabel(entry, t)}
              hint={entry.description}
              selected={entry.id === level}
              tabStop={entry.id === level || (!anySelected && index === 0)}
              disabled={disabled}
              onPick={() => onPick(entry.id)}
            />
          ))}
        </div>
      )}
      {context !== undefined && <ContextGroup model={model} disabled={disabled} {...context} />}
    </div>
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
