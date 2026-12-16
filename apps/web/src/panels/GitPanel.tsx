import type { GitStatus, ThreadWorktree } from "@zulv/contracts";
import {
  ChevronRight,
  Columns2,
  MessageSquareText,
  Minus,
  Plus,
  RefreshCw,
  Rows2,
  Sparkles,
  Undo2,
} from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { OPERATION_KEYS } from "../thread/gitBadge.ts";
import { insertIntoComposer } from "../composer/composerInsert.ts";
import { conflictPrompt } from "./conflicts.ts";
import { parsePatch } from "./diffModel.ts";
import { loadDiffMode, saveDiffMode } from "./diffPrefs.ts";
import { DiffBody, type DiffMode } from "./DiffView.tsx";
import { useReview, type ReviewApi } from "./useReview.ts";
import {
  commitMode,
  groupFiles,
  splitPath,
  statusLetter,
  type GitRow,
  type GitRows,
  type GitSection,
} from "./gitRows.ts";
import { GitFiles } from "./GitFiles.tsx";
import { GitHistory } from "./GitHistory.tsx";
import { RemoteBar } from "./RemoteBar.tsx";
import { WorktreeBar } from "./WorktreeBar.tsx";
import styles from "./GitPanel.module.css";

interface GitPanelProps {
  readonly threadId: string;
  readonly status: GitStatus | null;
  readonly refresh: () => void;
  /** 有写权限才能暂存、提交、丢弃;只读连接只能看。 */
  readonly canWrite: boolean;
  /** worktree 线程的信息(基准分支、分支名);本地线程没有。 */
  readonly worktree: ThreadWorktree | undefined;
  /** 线程所属项目(本地线程的分支菜单用它列分支)。 */
  readonly projectId: string;
  /** 在文件标签页里打开一个文件;没有(或只读连接)就不显示底部的"文件"区。 */
  readonly onOpenFile?: ((path: string) => void) | undefined;
}

/** 展开一个文件时的 diff:新的状态来了(`version` 变了)就重新读,读的时候先留着旧的;能在 hunk 头上暂存 / 丢弃单个 hunk。 */
function RowDiff({
  threadId,
  row,
  version,
  mode,
  review,
  canWrite,
  refresh,
}: {
  readonly threadId: string;
  readonly row: GitRow;
  readonly version: unknown;
  readonly mode: DiffMode;
  readonly review: ReviewApi;
  readonly canWrite: boolean;
  readonly refresh: () => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<
    | { readonly kind: "loading" }
    | { readonly kind: "error"; readonly message: string }
    | { readonly kind: "ready"; readonly patch: string; readonly truncated: boolean }
  >({ kind: "loading" });
  const [hunkError, setHunkError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    connection
      .request("getGitFileDiff", {
        threadId,
        path: row.path,
        ...(row.origPath === undefined ? {} : { origPath: row.origPath }),
        kind: row.diff,
      })
      .then(
        (diff) => live && setState({ kind: "ready", ...diff }),
        (reason: unknown) => live && setState({ kind: "error", message: errorText(reason) }),
      );
    return () => {
      live = false;
    };
  }, [threadId, row.path, row.origPath, row.diff, version]);
  const files = useMemo(() => (state.kind === "ready" ? parsePatch(state.patch) : []), [state]);

  // 单个 hunk 的操作只对已暂存 / 未暂存的普通修改有意义(未跟踪、冲突、重命名都没有)
  const hunkKind =
    row.diff === "untracked" || row.section === "conflicted" || row.origPath !== undefined
      ? null
      : row.diff;
  const apply = async (action: "stage" | "unstage" | "discard", hunk: number, header: string) => {
    if (hunkKind === null) return;
    setHunkError(null);
    setConfirm(null);
    try {
      await connection.request("gitApplyHunk", {
        threadId,
        path: row.path,
        kind: hunkKind,
        action,
        hunkIndex: hunk,
        hunk: header,
      });
    } catch (reason) {
      setHunkError(errorText(reason));
    } finally {
      refresh();
    }
  };
  const hunkActions =
    canWrite && hunkKind !== null
      ? (hunk: number, header: string) => (
          <span className={styles.hunkButtons}>
            {hunkKind === "unstaged" && (
              <Button
                size="xs"
                variant={confirm === hunk ? "danger" : "ghost"}
                icon={confirm !== hunk}
                aria-label={t("gitPanel.discardHunk")}
                title={confirm === hunk ? t("gitPanel.discardHint") : t("gitPanel.discardHunk")}
                onClick={() =>
                  confirm === hunk ? void apply("discard", hunk, header) : setConfirm(hunk)
                }
              >
                {confirm === hunk ? (
                  t("gitPanel.confirmDiscard")
                ) : (
                  <Undo2 size={13} strokeWidth={1.75} aria-hidden />
                )}
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              icon
              aria-label={
                hunkKind === "staged" ? t("gitPanel.unstageHunk") : t("gitPanel.stageHunk")
              }
              title={hunkKind === "staged" ? t("gitPanel.unstageHunk") : t("gitPanel.stageHunk")}
              onClick={() => void apply(hunkKind === "staged" ? "unstage" : "stage", hunk, header)}
            >
              {hunkKind === "staged" ? (
                <Minus size={14} strokeWidth={1.75} aria-hidden />
              ) : (
                <Plus size={14} strokeWidth={1.75} aria-hidden />
              )}
            </Button>
          </span>
        )
      : undefined;

  if (state.kind === "loading") return <div className={styles.note}>{t("common.loading")}</div>;
  if (state.kind === "error") return <div className="form-error">{state.message}</div>;
  return (
    <div className={styles.diff}>
      {hunkError !== null && <div className="form-error">{hunkError}</div>}
      {files.length === 0 && <div className={styles.note}>{t("gitPanel.noDiff")}</div>}
      {files.map((file, index) => (
        <div key={`${index}:${file.path}`}>
          {files.length > 1 && <div className={styles.diffFile}>{file.path}</div>}
          <DiffBody file={file} mode={mode} review={review} hunkActions={hunkActions} />
        </div>
      ))}
      {state.truncated && <div className="form-error">{t("diff.truncated")}</div>}
    </div>
  );
}

interface RowActions {
  readonly canWrite: boolean;
  readonly confirming: string | null;
  readonly expanded: ReadonlySet<string>;
  readonly mode: DiffMode;
  readonly review: ReviewApi;
  readonly refresh: () => void;
  readonly toggle: (key: string) => void;
  readonly stage: (rows: ReadonlyArray<GitRow>) => void;
  readonly unstage: (rows: ReadonlyArray<GitRow>) => void;
  readonly discard: (rows: ReadonlyArray<GitRow>, confirmKey: string) => void;
  readonly resolve: (row: GitRow, side: "ours" | "theirs" | "mark") => void;
}

function FileRow({
  row,
  actions,
  threadId,
  version,
}: {
  readonly row: GitRow;
  readonly actions: RowActions;
  readonly threadId: string;
  readonly version: unknown;
}) {
  const { t } = useTranslation();
  const { dir, name } = splitPath(row.path);
  const open = actions.expanded.has(row.key);
  const staged = row.section === "staged";
  const confirming = actions.confirming === row.key;
  return (
    <div className={styles.rowGroup}>
      <div className={styles.row} data-git-row={row.key}>
        <button
          type="button"
          className={styles.rowMain}
          aria-expanded={open}
          title={row.origPath === undefined ? row.path : `${row.origPath} → ${row.path}`}
          onClick={() => actions.toggle(row.key)}
        >
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className={styles.chevron}
            data-open={open || undefined}
            aria-hidden
          />
          <span className={styles.path}>
            <span className={styles.dir}>{dir}</span>
            {name}
          </span>
          <span className={styles.letter} data-kind={row.kind}>
            {statusLetter(row.kind)}
          </span>
        </button>
        {actions.canWrite && (
          <span className={styles.rowActions} data-confirming={confirming || undefined}>
            {row.section === "conflicted" &&
              (["ours", "theirs", "mark"] as const).map((side) => (
                <Button
                  key={side}
                  size="xs"
                  variant="ghost"
                  title={t(`gitPanel.conflict.${side}Hint`)}
                  onClick={() => actions.resolve(row, side)}
                >
                  {t(`gitPanel.conflict.${side}`)}
                </Button>
              ))}
            {row.section !== "conflicted" && (
              <Button
                size="xs"
                variant={confirming ? "danger" : "ghost"}
                icon={!confirming}
                aria-label={t("gitPanel.discard")}
                title={confirming ? t("gitPanel.discardHint") : t("gitPanel.discard")}
                onClick={() => actions.discard([row], row.key)}
              >
                {confirming ? (
                  t("gitPanel.confirmDiscard")
                ) : (
                  <Undo2 size={13} strokeWidth={1.75} aria-hidden />
                )}
              </Button>
            )}
            {row.section !== "conflicted" && !confirming && (
              <Button
                size="xs"
                variant="ghost"
                icon
                aria-label={staged ? t("gitPanel.unstage") : t("gitPanel.stage")}
                title={staged ? t("gitPanel.unstage") : t("gitPanel.stage")}
                onClick={() => (staged ? actions.unstage([row]) : actions.stage([row]))}
              >
                {staged ? (
                  <Minus size={14} strokeWidth={1.75} aria-hidden />
                ) : (
                  <Plus size={14} strokeWidth={1.75} aria-hidden />
                )}
              </Button>
            )}
          </span>
        )}
      </div>
      {open && (
        <RowDiff
          threadId={threadId}
          row={row}
          version={version}
          mode={actions.mode}
          review={actions.review}
          canWrite={actions.canWrite}
          refresh={actions.refresh}
        />
      )}
    </div>
  );
}

function Section({
  section,
  rows,
  actions,
  threadId,
  version,
}: {
  readonly section: GitSection;
  readonly rows: ReadonlyArray<GitRow>;
  readonly actions: RowActions;
  readonly threadId: string;
  readonly version: unknown;
}) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  const confirmKey = `all:${section}`;
  const confirming = actions.confirming === confirmKey;
  return (
    <section className={styles.section} data-git-section={section}>
      <header className={styles.sectionHead}>
        <span className={styles.sectionTitle}>{t(`gitPanel.section.${section}`)}</span>
        <span className={styles.count}>{rows.length}</span>
        {actions.canWrite && section !== "conflicted" && (
          <span className={styles.sectionActions}>
            {section === "unstaged" && (
              <Button
                size="xs"
                variant={confirming ? "danger" : "ghost"}
                icon={!confirming}
                aria-label={t("gitPanel.discardAll")}
                title={confirming ? t("gitPanel.discardHint") : t("gitPanel.discardAll")}
                onClick={() => actions.discard(rows, confirmKey)}
              >
                {confirming ? (
                  t("gitPanel.confirmDiscard")
                ) : (
                  <Undo2 size={13} strokeWidth={1.75} aria-hidden />
                )}
              </Button>
            )}
            {!confirming && (
              <Button
                size="xs"
                variant="ghost"
                icon
                aria-label={
                  section === "staged" ? t("gitPanel.unstageAll") : t("gitPanel.stageAll")
                }
                title={section === "staged" ? t("gitPanel.unstageAll") : t("gitPanel.stageAll")}
                onClick={() => (section === "staged" ? actions.unstage(rows) : actions.stage(rows))}
              >
                {section === "staged" ? (
                  <Minus size={14} strokeWidth={1.75} aria-hidden />
                ) : (
                  <Plus size={14} strokeWidth={1.75} aria-hidden />
                )}
              </Button>
            )}
          </span>
        )}
      </header>
      {rows.map((row) => (
        <FileRow key={row.key} row={row} actions={actions} threadId={threadId} version={version} />
      ))}
    </section>
  );
}

/** 合并 / 变基 / 拣选 / 回滚进行中:显示还剩几个冲突,能继续、跳过、中止,或者把冲突交给 agent。 */
function OperationBar({
  threadId,
  status,
  rows,
  canWrite,
  refresh,
}: {
  readonly threadId: string;
  readonly status: GitStatus;
  readonly rows: GitRows;
  readonly canWrite: boolean;
  readonly refresh: () => void;
}) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [confirmAbort, setConfirmAbort] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const operation = status.operation;
  if (operation === null) return null;
  const conflicts = rows.conflicted.length;
  const act = async (action: "continue" | "abort" | "skip") => {
    setPending(true);
    setError(null);
    setNotice(null);
    setConfirmAbort(false);
    try {
      const result = await connection.request("gitOperation", { threadId, action });
      if (action === "continue" && !result.done) setNotice(t("gitPanel.operation.again"));
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
      refresh();
    }
  };
  return (
    <div className={styles.operationBar} data-git-operation={operation}>
      <div className={styles.operationText}>
        {t(`thread.header.operation.${OPERATION_KEYS[operation]}`)}
        {conflicts > 0
          ? ` · ${t("gitPanel.operation.conflicts", { count: conflicts })}`
          : ` · ${t("gitPanel.operation.ready")}`}
      </div>
      {operation === "rebase" && conflicts > 0 && (
        <div className={styles.note}>{t("gitPanel.operation.rebaseHint")}</div>
      )}
      {canWrite && (
        <div className={styles.operationButtons}>
          <Button
            size="xs"
            variant="primary"
            disabled={pending || conflicts > 0}
            onClick={() => void act("continue")}
          >
            {t("gitPanel.operation.continue")}
          </Button>
          {operation !== "merge" && (
            <Button size="xs" variant="outline" disabled={pending} onClick={() => void act("skip")}>
              {t("gitPanel.operation.skip")}
            </Button>
          )}
          <Button
            size="xs"
            variant={confirmAbort ? "danger" : "outline"}
            disabled={pending}
            onClick={() => (confirmAbort ? void act("abort") : setConfirmAbort(true))}
          >
            {confirmAbort ? t("gitPanel.operation.confirmAbort") : t("gitPanel.operation.abort")}
          </Button>
          {conflicts > 0 && (
            <Button
              size="xs"
              variant="ghost"
              title={t("gitPanel.operation.askAgentHint")}
              onClick={() =>
                insertIntoComposer(
                  conflictPrompt(
                    operation,
                    rows.conflicted.map((row) => row.path),
                  ),
                )
              }
            >
              <Sparkles size={13} strokeWidth={1.75} aria-hidden />
              {t("gitPanel.operation.askAgent")}
            </Button>
          )}
        </div>
      )}
      {error !== null && <div className="form-error">{error}</div>}
      {notice !== null && <div className={styles.note}>{notice}</div>}
    </div>
  );
}

/**
 * 右侧面板的"源代码管理"标签页:提交说明和提交按钮在上,冲突 / 已暂存 / 更改三组文件在下,
 * 每个文件可以展开看 diff、暂存、丢弃。数据来自线程的 Git 状态(`useGitStatus`),
 * 动作做完后重新读一次状态。
 */
export function GitPanel({
  threadId,
  status,
  refresh,
  canWrite,
  worktree,
  projectId,
  onOpenFile,
}: GitPanelProps) {
  const { t } = useTranslation();
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState<"commit" | "generate" | "action" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [confirming, setConfirming] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<DiffMode>(loadDiffMode);
  const review = useReview();
  // 提交、合并这类的结果提示只留几秒,免得一直挂着过期的信息
  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  const rows = useMemo(() => groupFiles(status?.files ?? []), [status]);
  const mode = commitMode(rows);

  const run = async (kind: "commit" | "generate" | "action", task: () => Promise<void>) => {
    setPending(kind);
    setError(null);
    setNotice(null);
    try {
      await task();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(null);
      refresh();
    }
  };
  const paths = (list: ReadonlyArray<GitRow>) => list.map((row) => row.path);
  const actions: RowActions = {
    canWrite,
    confirming,
    expanded,
    mode: viewMode,
    review,
    refresh,
    toggle: (key) =>
      setExpanded((current) => {
        const next = new Set(current);
        if (!next.delete(key)) next.add(key);
        return next;
      }),
    stage: (list) =>
      void run("action", () =>
        connection
          .request("gitSetStaged", { threadId, paths: paths(list), staged: true })
          .then(() => {}),
      ),
    unstage: (list) =>
      void run("action", () =>
        connection
          .request("gitSetStaged", { threadId, paths: paths(list), staged: false })
          .then(() => {}),
      ),
    resolve: (row, side) =>
      void run("action", () =>
        connection.request("gitResolveConflict", { threadId, path: row.path, side }).then(() => {}),
      ),
    discard: (list, confirmKey) => {
      if (confirming !== confirmKey) return setConfirming(confirmKey);
      setConfirming(null);
      const scope = list[0]?.section === "unstaged" ? "unstaged" : "all";
      void run("action", () =>
        connection.request("gitDiscard", { threadId, paths: paths(list), scope }).then(() => {}),
      );
    },
  };

  const generate = () =>
    void run("generate", async () => {
      const result = await connection.request("generateCommitMessage", { threadId });
      setMessage(result.message);
    });
  const commit = () =>
    void run("commit", async () => {
      const result = await connection.request("gitCommit", {
        threadId,
        message,
        stageAll: mode === "all",
      });
      setMessage("");
      setNotice(t("gitPanel.committed", { sha: result.sha }));
    });
  const canCommit = canWrite && mode !== "none" && message.trim() !== "" && pending === null;
  const onMessageKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && canCommit) {
      event.preventDefault();
      commit();
    }
  };

  const total = rows.conflicted.length + rows.staged.length + rows.unstaged.length;
  return (
    <section className={styles.root} data-git-panel>
      <header className={styles.header}>
        <span className={styles.title}>
          {t("rightPanel.surface.git")}
          {status?.operation != null && (
            <span className={styles.operation}>
              {t(`thread.header.operation.${OPERATION_KEYS[status.operation]}`)}
            </span>
          )}
        </span>
        <span className={styles.tools}>
          {review.comments.length > 0 && (
            <Button
              size="xs"
              variant="primary"
              title={t("diffView.sendHint")}
              onClick={() => review.send("the uncommitted changes in this thread")}
            >
              <MessageSquareText size={13} strokeWidth={1.75} aria-hidden />
              {t("diffView.send", { count: review.comments.length })}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={viewMode === "split" ? t("diff.unified") : t("diff.split")}
            title={viewMode === "split" ? t("diff.unified") : t("diff.split")}
            onClick={() => {
              const next = viewMode === "split" ? "unified" : "split";
              setViewMode(next);
              saveDiffMode(next);
            }}
          >
            {viewMode === "split" ? (
              <Rows2 size={14} strokeWidth={1.75} aria-hidden />
            ) : (
              <Columns2 size={14} strokeWidth={1.75} aria-hidden />
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={t("gitPanel.refresh")}
            title={t("gitPanel.refresh")}
            onClick={refresh}
          >
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden />
          </Button>
        </span>
      </header>
      {status !== null && (
        <RemoteBar
          threadId={threadId}
          status={status}
          refresh={refresh}
          canWrite={canWrite}
          branchMenuProject={worktree === undefined ? projectId : undefined}
        />
      )}
      {status !== null && (
        <OperationBar
          threadId={threadId}
          status={status}
          rows={rows}
          canWrite={canWrite}
          refresh={refresh}
        />
      )}
      {status !== null && worktree !== undefined && (
        <WorktreeBar
          threadId={threadId}
          status={status}
          worktree={worktree}
          refresh={refresh}
          canWrite={canWrite}
        />
      )}
      <div className={styles.body}>
        {canWrite ? (
          <div className={styles.commit}>
            <textarea
              value={message}
              rows={3}
              placeholder={t("gitPanel.messagePlaceholder")}
              aria-label={t("gitPanel.messagePlaceholder")}
              disabled={pending === "commit"}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={onMessageKeyDown}
            />
            <div className={styles.commitBar}>
              <Button
                size="sm"
                variant="ghost"
                icon
                aria-label={t("gitPanel.generate")}
                title={pending === "generate" ? t("gitPanel.generating") : t("gitPanel.generate")}
                disabled={mode === "none" || pending !== null}
                onClick={generate}
              >
                <Sparkles size={14} strokeWidth={1.75} aria-hidden />
              </Button>
              <Button size="sm" variant="primary" disabled={!canCommit} onClick={commit}>
                {mode === "all" ? t("gitPanel.commitAll") : t("gitPanel.commit")}
              </Button>
            </div>
          </div>
        ) : (
          <div className={styles.note}>{t("gitPanel.readOnly")}</div>
        )}
        {error !== null && <div className="form-error">{error}</div>}
        {notice !== null && <div className={styles.note}>{notice}</div>}
        {status === null ? (
          <div className="empty">
            {worktree === undefined ? t("common.loading") : t("gitPanel.worktreePending")}
          </div>
        ) : (
          <>
            {total === 0 && <div className="empty">{t("gitPanel.clean")}</div>}
            <Section
              section="conflicted"
              rows={rows.conflicted}
              actions={actions}
              threadId={threadId}
              version={status}
            />
            <Section
              section="staged"
              rows={rows.staged}
              actions={actions}
              threadId={threadId}
              version={status}
            />
            <Section
              section="unstaged"
              rows={rows.unstaged}
              actions={actions}
              threadId={threadId}
              version={status}
            />
            {status.truncated && <div className="form-error">{t("gitPanel.truncated")}</div>}
            {canWrite && onOpenFile !== undefined && (
              <GitFiles
                key={threadId}
                threadId={threadId}
                projectId={projectId}
                status={status}
                onOpenFile={onOpenFile}
              />
            )}
            <GitHistory threadId={threadId} head={status.head} mode={viewMode} />
          </>
        )}
      </div>
    </section>
  );
}
