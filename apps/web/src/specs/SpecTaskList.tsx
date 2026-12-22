import { parseSpecTasks, type SpecTask, type SpecTasksReport } from "@zulv/shared/specs";
import { Check, ChevronRight, Circle, CircleDot, ListChecks } from "lucide-react";
import { memo, useMemo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import styles from "./SpecTaskList.module.css";

const STATUS_LABELS = {
  pending: "specTasks.status.pending",
  in_progress: "specTasks.status.inProgress",
  completed: "specTasks.status.completed",
} as const;

function TaskIcon({ status }: { readonly status: SpecTask["status"] }) {
  if (status === "completed") {
    return <Check size={14} strokeWidth={2} className={styles.taskIcon} aria-hidden />;
  }
  if (status === "in_progress") {
    return <CircleDot size={14} strokeWidth={1.75} className={styles.taskIcon} aria-hidden />;
  }
  return <Circle size={14} strokeWidth={1.75} className={styles.taskIcon} aria-hidden />;
}

/**
 * Kiro Spec 的 tasks.md 任务清单。
 * 数据来自解析 spec 文件(而非 ACP plan 更新),只读展示——勾选状态由 Kiro 自己维护。
 * 顶栏显示进度(如"任务 3/12"),默认展开;任务按缩进分两层。
 */
export const SpecTaskList = memo(function SpecTaskList({
  content,
  defaultOpen = true,
}: {
  /** tasks.md 的全文内容。 */
  readonly content: string;
  readonly defaultOpen?: boolean;
}) {
  const { t } = useTranslation();
  const report: SpecTasksReport = useMemo(() => parseSpecTasks(content), [content]);
  const [open, setOpen] = useState(defaultOpen);

  if (report.total === 0) return null;

  const current = report.tasks.find((task) => task.status === "in_progress");

  return (
    <div className={styles.root} data-spec-tasks data-open={open || undefined}>
      <button
        type="button"
        className={styles.head}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <ListChecks size={15} strokeWidth={1.75} className={styles.headIcon} aria-hidden />
        <span className={styles.title}>
          {t("specTasks.title", { done: report.completed, total: report.total })}
        </span>
        {!open && current !== undefined && <span className={styles.current}>{current.text}</span>}
        <ChevronRight size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
      </button>
      {open && (
        <ul className={`${styles.entries} selectable`}>
          {report.tasks.map((task, index) => (
            <li
              key={index}
              className={styles.entry}
              data-status={task.status}
              data-depth={task.depth}
              title={t(STATUS_LABELS[task.status])}
            >
              <TaskIcon status={task.status} />
              <span className={styles.entryText}>{task.text}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});
