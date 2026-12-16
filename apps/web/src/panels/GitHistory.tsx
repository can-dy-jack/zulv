import type { CommitDetail, CommitSummary } from "@zulv/contracts";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { parsePatch } from "./diffModel.ts";
import { DiffBody, type DiffMode } from "./DiffView.tsx";
import styles from "./GitHistory.module.css";

const PAGE = 30;

function CommitBody({
  threadId,
  sha,
  mode,
}: {
  readonly threadId: string;
  readonly sha: string;
  readonly mode: DiffMode;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<
    | { readonly kind: "loading" }
    | { readonly kind: "error"; readonly message: string }
    | { readonly kind: "ready"; readonly detail: CommitDetail }
  >({ kind: "loading" });
  useEffect(() => {
    let live = true;
    connection.request("getGitCommit", { threadId, sha }).then(
      (detail) => live && setState({ kind: "ready", detail }),
      (reason: unknown) => live && setState({ kind: "error", message: errorText(reason) }),
    );
    return () => {
      live = false;
    };
  }, [threadId, sha]);
  const files = useMemo(
    () => (state.kind === "ready" ? parsePatch(state.detail.patch) : []),
    [state],
  );
  if (state.kind === "loading") return <div className={styles.note}>{t("common.loading")}</div>;
  if (state.kind === "error") return <div className="form-error">{state.message}</div>;
  const body = state.detail.message.split("\n").slice(1).join("\n").trim();
  return (
    <div className={styles.detail}>
      {body !== "" && <pre className={`${styles.message} selectable`}>{body}</pre>}
      {files.map((file, index) => (
        <div key={`${index}:${file.path}`}>
          <div className={styles.fileName}>
            {file.oldPath === null ? file.path : `${file.oldPath} → ${file.path}`}
            <span className={styles.add}> +{file.additions}</span>
            <span className={styles.del}> −{file.deletions}</span>
          </div>
          <DiffBody file={file} mode={mode} />
        </div>
      ))}
      {state.detail.truncated && <div className="form-error">{t("diff.truncated")}</div>}
    </div>
  );
}

/**
 * 源代码管理底部的"提交历史":当前分支最近的提交(分页),点一个展开它的说明和改动。
 * 默认收起,展开时才读;`head` 变了(提交、拉取、切分支)重新读第一页。
 */
export function GitHistory({
  threadId,
  head,
  mode,
}: {
  readonly threadId: string;
  readonly head: string | null;
  readonly mode: DiffMode;
}) {
  const { t } = useTranslation();
  const { formatRelativeTime } = useDateTimeFormat();
  const [open, setOpen] = useState(false);
  const [commits, setCommits] = useState<ReadonlyArray<CommitSummary>>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(
    async (skip: number) => {
      setLoading(true);
      setError(null);
      try {
        const page = await connection.request("getGitLog", { threadId, limit: PAGE, skip });
        setCommits((current) => (skip === 0 ? page.commits : [...current, ...page.commits]));
        setHasMore(page.hasMore);
      } catch (reason) {
        setError(errorText(reason));
      } finally {
        setLoading(false);
      }
    },
    [threadId],
  );
  useEffect(() => {
    if (open) void load(0);
  }, [open, head, load]);

  return (
    <section className={styles.root} data-git-history>
      <button
        type="button"
        className={styles.head}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <ChevronRight
          size={14}
          strokeWidth={1.75}
          className={styles.chevron}
          data-open={open || undefined}
          aria-hidden
        />
        {t("gitPanel.history")}
      </button>
      {open && (
        <>
          {commits.length === 0 && !loading && error === null && (
            <div className={styles.note}>{t("gitPanel.noCommits")}</div>
          )}
          {commits.map((commit) => (
            <div key={commit.sha}>
              <button
                type="button"
                className={styles.commit}
                aria-expanded={expanded === commit.sha}
                title={commit.sha}
                onClick={() =>
                  setExpanded((current) => (current === commit.sha ? null : commit.sha))
                }
              >
                <span className={styles.subject}>{commit.subject}</span>
                {commit.refs.map((ref) => (
                  <span key={ref} className={styles.ref}>
                    {ref}
                  </span>
                ))}
                <span className={styles.meta}>
                  {commit.shortSha} · {commit.author} · {formatRelativeTime(commit.date)}
                </span>
              </button>
              {expanded === commit.sha && (
                <CommitBody threadId={threadId} sha={commit.sha} mode={mode} />
              )}
            </div>
          ))}
          {error !== null && <div className="form-error">{error}</div>}
          {loading && <div className={styles.note}>{t("common.loading")}</div>}
          {hasMore && !loading && (
            <div className={styles.more}>
              <Button size="xs" variant="ghost" onClick={() => void load(commits.length)}>
                {t("gitPanel.loadMore")}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
