import { useEffect, useMemo, useRef, useState, type UIEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { parsePatch, type FileDiff } from "../panels/diffModel.ts";
import { DiffBody } from "../panels/DiffView.tsx";
import { connection } from "../state/runtime.ts";
import type { Attempt } from "./attempts.ts";
import { fileMatrix } from "./fileMatrix.ts";
import styles from "./AttemptsDialog.module.css";

const stat = (file: FileDiff) => `+${file.additions} −${file.deletions}`;

/**
 * 并行方案按文件对比:所有方案动过的文件列成一张表(被越多方案改的越靠前),
 * 每行显示每个方案对它的增删;点开一行,各方案对这个文件的 diff 并排放(每个方案一列)。
 */
export function AttemptFiles({ attempts }: { readonly attempts: ReadonlyArray<Attempt> }) {
  const { t } = useTranslation();
  const key = attempts.map((attempt) => attempt.entry.thread.id).join(",");
  const [state, setState] = useState<
    | { readonly kind: "loading" }
    | { readonly kind: "error"; readonly message: string }
    | {
        readonly kind: "ready";
        readonly files: ReadonlyArray<ReadonlyArray<FileDiff>>;
        readonly truncated: boolean;
      }
  >({ kind: "loading" });
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    let live = true;
    setState({ kind: "loading" });
    Promise.all(
      attempts.map((attempt) =>
        connection
          .request("getWorktreeDiff", { threadId: attempt.entry.thread.id })
          // worktree 还没建好的方案当作没改任何文件
          .catch(() => null),
      ),
    ).then(
      (diffs) =>
        live &&
        setState({
          kind: "ready",
          files: diffs.map((diff) => (diff === null ? [] : parsePatch(diff.patch))),
          truncated: diffs.some((diff) => diff?.truncated === true),
        }),
      (reason: unknown) => live && setState({ kind: "error", message: errorText(reason) }),
    );
    return () => {
      live = false;
    };
    // attempts 每次渲染都是新数组;内容变了才重读
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  // 并排的几列一起滚:一列滚了就把别的列拉到同一个位置(拉动别的列触发的滚动事件用 `syncing` 挡掉)
  const syncing = useRef(false);
  const syncScroll = (event: UIEvent<HTMLDivElement>) => {
    const source = event.target as HTMLElement;
    if (syncing.current || source.dataset["syncScroll"] === undefined) return;
    syncing.current = true;
    for (const other of event.currentTarget.querySelectorAll<HTMLElement>("[data-sync-scroll]"))
      if (other !== source) {
        other.scrollTop = source.scrollTop;
        other.scrollLeft = source.scrollLeft;
      }
    requestAnimationFrame(() => {
      syncing.current = false;
    });
  };
  const rows = useMemo(() => (state.kind === "ready" ? fileMatrix(state.files) : []), [state]);

  if (state.kind === "loading") return <div className={styles.note}>{t("common.loading")}</div>;
  if (state.kind === "error") return <div className="form-error">{state.message}</div>;
  return (
    <div className={styles.matrix} data-attempt-files>
      {state.truncated && <div className="form-error">{t("diff.truncated")}</div>}
      {rows.length === 0 && <div className={styles.note}>{t("attempts.noChangesAny")}</div>}
      {rows.map((row) => {
        const open = expanded.has(row.path);
        return (
          <div key={row.path} className={styles.matrixRow}>
            <button
              type="button"
              className={styles.matrixHead}
              aria-expanded={open}
              onClick={() =>
                setExpanded((current) => {
                  const next = new Set(current);
                  if (!next.delete(row.path)) next.add(row.path);
                  return next;
                })
              }
            >
              <span className={styles.filePath}>{row.path}</span>
              <span className={styles.chips}>
                {row.perAttempt.map((file, index) => (
                  <span
                    key={attempts[index]!.entry.thread.id}
                    className={styles.chip}
                    data-touched={file !== null || undefined}
                  >
                    {attempts[index]!.index}: {file === null ? "—" : stat(file)}
                  </span>
                ))}
              </span>
            </button>
            {open && (
              <div
                className={styles.columns}
                style={{ gridTemplateColumns: `repeat(${attempts.length}, minmax(0, 1fr))` }}
                onScrollCapture={syncScroll}
              >
                {row.perAttempt.map((file, index) => (
                  <div key={attempts[index]!.entry.thread.id} className={styles.column}>
                    <div className={styles.columnHead}>
                      {t("attempts.attempt", {
                        index: attempts[index]!.index,
                        count: attempts.length,
                      })}
                    </div>
                    {file === null ? (
                      <div className={styles.note}>{t("attempts.untouched")}</div>
                    ) : (
                      <div className={styles.columnBody} data-sync-scroll>
                        <DiffBody file={file} mode="unified" />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
