import type { AttemptSummary, ShellThread } from "@zulv/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { parallelTopic } from "../new-thread/parallel.ts";
import { newId } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import { parsePatch } from "../panels/diffModel.ts";
import { AttemptDiffFile } from "./AttemptDiffFile.tsx";
import { AttemptFiles } from "./AttemptFiles.tsx";
import { AttemptPair } from "./AttemptPair.tsx";
import { attemptStatus, attemptsOf, type Attempt } from "./attempts.ts";
import styles from "./AttemptsDialog.module.css";

const REFRESH_MS = 15_000;

interface AttemptsDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly threads: ReadonlyArray<ShellThread>;
  readonly currentThreadId: string;
  readonly onOpenThread: (threadId: string) => void;
}

/** 一个方案相对创建起点的整分支 diff:按文件折叠,展开哪个才渲染哪个。 */
function AttemptDiff({ threadId }: { readonly threadId: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<
    | { readonly kind: "loading" }
    | { readonly kind: "error"; readonly message: string }
    | { readonly kind: "ready"; readonly patch: string; readonly truncated: boolean }
  >({ kind: "loading" });
  useEffect(() => {
    let live = true;
    connection.request("getWorktreeDiff", { threadId }).then(
      (diff) => live && setState({ kind: "ready", ...(diff ?? { patch: "", truncated: false }) }),
      (reason: unknown) => live && setState({ kind: "error", message: errorText(reason) }),
    );
    return () => {
      live = false;
    };
  }, [threadId]);
  const files = useMemo(() => (state.kind === "ready" ? parsePatch(state.patch) : []), [state]);
  if (state.kind === "loading") return <div className={styles.note}>{t("common.loading")}</div>;
  if (state.kind === "error") return <div className="form-error">{state.message}</div>;
  return (
    <div className={styles.diff} data-attempt-diff>
      {files.length === 0 && <div className={styles.note}>{t("diff.noChanges")}</div>}
      {files.map((file, index) => (
        <AttemptDiffFile key={`${index}:${file.path}`} file={file} />
      ))}
      {state.truncated && <div className="form-error">{t("diff.truncated")}</div>}
    </div>
  );
}

function AttemptCard({
  attempt,
  count,
  current,
  summary,
  busy,
  onOpen,
  onAdopt,
}: {
  readonly attempt: Attempt;
  readonly count: number;
  readonly current: boolean;
  readonly summary: AttemptSummary | null | undefined;
  readonly busy: boolean;
  readonly onOpen: () => void;
  readonly onAdopt: () => void;
}) {
  const { t } = useTranslation();
  const { thread } = attempt.entry;
  const status = attemptStatus(attempt.entry);
  const stats = summary?.stats ?? null;
  const base = thread.worktree?.baseBranch;
  const [showDiff, setShowDiff] = useState(false);
  const adoptBlocked =
    status === "running"
      ? t("attempts.blockedRunning")
      : base === undefined
        ? t("attempts.blockedNoBase")
        : null;
  return (
    <div className={styles.card} data-attempt={thread.id} data-current={current || undefined}>
      <div className={styles.head}>
        <span className={styles.title}>
          {t("attempts.attempt", { index: attempt.index, count })}
        </span>
        <span className={styles.status} data-status={status}>
          {t(`attempts.status.${status}`)}
        </span>
        <span className={styles.meta}>
          {[thread.agentId, thread.modelId].filter((part) => part !== undefined).join(" · ")}
        </span>
      </div>
      <div className={styles.stats}>
        {summary === undefined
          ? t("common.loading")
          : stats === null
            ? t("attempts.noWorktree")
            : stats.files === 0 && stats.commits === 0
              ? t("attempts.noChanges")
              : `${t("diff.fileCount", { count: stats.files })} · +${stats.additions} −${stats.deletions} · ${t("attempts.commits", { count: stats.commits })}`}
        {thread.worktree !== undefined && (
          <span className={styles.branch}>{thread.worktree.branch}</span>
        )}
      </div>
      {summary?.lastReply != null && (
        <div className={`${styles.reply} selectable`}>{summary.lastReply}</div>
      )}
      {showDiff && <AttemptDiff threadId={thread.id} />}
      <div className={styles.actions}>
        <Button
          size="xs"
          variant="ghost"
          aria-pressed={showDiff}
          disabled={stats === null || (stats.files === 0 && !showDiff)}
          onClick={() => setShowDiff((current) => !current)}
        >
          {showDiff ? t("attempts.hideDiff") : t("attempts.showDiff")}
        </Button>
        <Button size="xs" variant="outline" onClick={onOpen}>
          {current ? t("attempts.close") : t("attempts.open")}
        </Button>
        <Button
          size="xs"
          variant="primary"
          disabled={adoptBlocked !== null || busy}
          title={adoptBlocked ?? undefined}
          onClick={onAdopt}
        >
          {t("attempts.adopt")}
        </Button>
      </div>
    </div>
  );
}

/**
 * 并行方案的对比:同一批方案并排列出状态、改动统计和 agent 最近一次回复的开头;
 * 可以打开某个方案看 diff,或"采用"它:提交 worktree 里的改动、压缩合并进基准分支并清理,可选删掉其余方案。
 */
export function AttemptsDialog({
  open,
  onOpenChange,
  threads,
  currentThreadId,
  onOpenThread,
}: AttemptsDialogProps) {
  const { t } = useTranslation();
  const attempts = attemptsOf(threads, currentThreadId);
  const [summaries, setSummaries] = useState<Readonly<Record<string, AttemptSummary | null>>>({});
  const [view, setView] = useState<"cards" | "files" | "pair">("cards");
  const [adopting, setAdopting] = useState<Attempt | null>(null);
  const [deleteOthers, setDeleteOthers] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const key = attempts.map((attempt) => attempt.entry.thread.id).join(",");
  const anyRunning = attempts.some((attempt) => attemptStatus(attempt.entry) === "running");

  const load = useCallback(() => {
    for (const id of key.split(",").filter((part) => part !== ""))
      connection.request("getAttemptSummary", { threadId: id }).then(
        (summary) => setSummaries((current) => ({ ...current, [id]: summary })),
        () => setSummaries((current) => ({ ...current, [id]: null })),
      );
  }, [key]);
  useEffect(() => {
    if (!open) return;
    load();
    if (!anyRunning) return;
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, load, anyRunning]);

  const adopt = async (chosen: Attempt) => {
    const { thread } = chosen.entry;
    const topic = parallelTopic(thread.title);
    setPending(true);
    setError(null);
    try {
      // agent 通常不替自己提交:先把 worktree 里的改动提交了,才能合并
      const status = await connection.request("getGitStatus", { threadId: thread.id });
      if (status !== null && status.files.length > 0)
        await connection.request("gitCommit", {
          threadId: thread.id,
          message: topic,
          stageAll: true,
        });
      const merged = await connection.request("mergeWorktree", {
        threadId: thread.id,
        strategy: "squash",
        message: topic,
        cleanup: true,
      });
      setAdopting(null);
      setNotice(
        t("attempts.adopted", {
          index: chosen.index,
          base: thread.worktree?.baseBranch ?? "",
          sha: merged.sha,
        }),
      );
      if (deleteOthers) {
        onOpenThread(thread.id);
        const failed: string[] = [];
        for (const other of attempts)
          if (other.entry.thread.id !== thread.id)
            await connection
              .request("dispatchCommand", {
                type: "thread.delete",
                commandId: newId(),
                threadId: other.entry.thread.id,
                discardWorktree: true,
              })
              .catch(() => failed.push(String(other.index)));
        if (failed.length > 0) setError(t("attempts.deleteFailed", { list: failed.join(", ") }));
      }
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
      load();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("attempts.title")}
      description={t("attempts.hint")}
      variant="wide"
    >
      <ErrorBoundary
        fallback={({ error, componentStack, reset }) => (
          <PanelCrash error={error} componentStack={componentStack} onRetry={reset} />
        )}
      >
        <div className={styles.root}>
          {attempts.length === 0 && <div className={styles.note}>{t("attempts.none")}</div>}
          {attempts.length > 1 && (
            <SegmentedControl
              label={t("attempts.view")}
              value={view}
              onChange={setView}
              options={[
                { value: "cards", label: t("attempts.viewCards") },
                { value: "files", label: t("attempts.viewFiles") },
                { value: "pair", label: t("attempts.viewPair") },
              ]}
            />
          )}
          {view === "files" && attempts.length > 1 && <AttemptFiles attempts={attempts} />}
          {view === "pair" && attempts.length > 1 && <AttemptPair attempts={attempts} />}
          {view === "cards" &&
            attempts.map((attempt) => (
              <AttemptCard
                key={attempt.entry.thread.id}
                attempt={attempt}
                count={attempts.length}
                current={attempt.entry.thread.id === currentThreadId}
                summary={summaries[attempt.entry.thread.id]}
                busy={pending}
                onOpen={() => {
                  if (attempt.entry.thread.id !== currentThreadId)
                    onOpenThread(attempt.entry.thread.id);
                  onOpenChange(false);
                }}
                onAdopt={() => {
                  setAdopting(attempt);
                  setNotice(null);
                  setError(null);
                }}
              />
            ))}
          {adopting !== null && (
            <div className={styles.confirm} data-adopt-confirm>
              <div>
                {t("attempts.confirm", {
                  index: adopting.index,
                  base: adopting.entry.thread.worktree?.baseBranch ?? "",
                })}
              </div>
              <label className={styles.inline}>
                <Switch
                  size="sm"
                  checked={deleteOthers}
                  onCheckedChange={setDeleteOthers}
                  aria-label={t("attempts.deleteOthers")}
                />
                <span>{t("attempts.deleteOthers")}</span>
              </label>
              <div className={styles.actions}>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={pending}
                  onClick={() => void adopt(adopting)}
                >
                  {pending ? t("worktreeBar.merging") : t("attempts.confirmAdopt")}
                </Button>
                <Button size="sm" disabled={pending} onClick={() => setAdopting(null)}>
                  {t("common.cancel")}
                </Button>
              </div>
            </div>
          )}
          {error !== null && <div className="form-error">{error}</div>}
          {notice !== null && <div className={styles.note}>{notice}</div>}
        </div>
      </ErrorBoundary>
    </Dialog>
  );
}
