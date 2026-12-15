import type { PlanEntry, TurnItem } from "@zulv/contracts";
import { ChevronRight, Circle, CircleCheck, CircleDot, ListChecks } from "lucide-react";
import { memo, useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import styles from "./Plan.module.css";

const STATUS_LABELS = {
  pending: "plan.status.pending",
  in_progress: "plan.status.in_progress",
  completed: "plan.status.completed",
} as const;

function EntryIcon({ status }: { readonly status: PlanEntry["status"] }) {
  const Icon = status === "completed" ? CircleCheck : status === "in_progress" ? CircleDot : Circle;
  return <Icon size={14} strokeWidth={1.75} className={styles.entryIcon} aria-hidden />;
}

/**
 * agent 的待办清单(ACP 的 `plan` 更新,每次整份替换):标题"待办 3/7",收起时标题后面是正在做的那项。
 * 整段时间线里最新的那份默认展开,更早的收起。
 */
export const PlanChecklist = memo(function PlanChecklist({
  item,
  latest,
  active,
  onExpand,
}: {
  readonly item: TurnItem;
  readonly latest: boolean;
  readonly active: boolean;
  readonly onExpand: () => void;
}) {
  const { t } = useTranslation();
  const entries = item.plan?.entries ?? [];
  const [open, setOpen] = useState(latest);
  // 有了更新的一份就把这份收起来
  useEffect(() => {
    if (!latest) setOpen(false);
  }, [latest]);
  const done = entries.filter((entry) => entry.status === "completed").length;
  const current = entries.find((entry) => entry.status === "in_progress");
  return (
    <div className={styles.checklist} data-plan-checklist data-open={open || undefined}>
      <button
        type="button"
        className={styles.checklistHead}
        aria-expanded={open}
        onClick={() => {
          if (!open) onExpand();
          setOpen(!open);
        }}
      >
        <ListChecks size={15} strokeWidth={1.75} className={styles.headIcon} aria-hidden />
        <span className={styles.checklistTitle}>
          {t("plan.checklist", { done, total: entries.length })}
        </span>
        {!open && current !== undefined && (
          <span className={`${styles.current} ${active ? styles.shine : ""}`}>
            {current.content}
          </span>
        )}
        <ChevronRight size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
      </button>
      {open && (
        <ul className={`${styles.entries} selectable`}>
          {entries.map((entry, index) => (
            <li
              key={index}
              className={styles.entry}
              data-status={entry.status}
              title={t(STATUS_LABELS[entry.status])}
            >
              <EntryIcon status={entry.status} />
              <span
                className={`${styles.entryText} ${active && entry.status === "in_progress" ? styles.shine : ""}`}
              >
                {entry.content}
              </span>
              {entry.priority === "high" && (
                <span className={styles.priority}>{t("plan.priorityHigh")}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});
