import { MessageSquarePlus, X } from "lucide-react";
import { Fragment, memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import {
  applyMarks,
  commentTarget,
  highlightDiffLines,
  intralineMarks,
  toSplitRows,
  type DiffLine,
  type FileDiff,
  type ReviewComment,
} from "./diffModel.ts";
import type { ReviewApi } from "./useReview.ts";
import styles from "./DiffView.module.css";

export type DiffMode = "unified" | "split";

/** 一个文件的 diff 一开始最多画这么多行,其余点一下再展开(几万行的文件会把页面拖死)。 */
const INITIAL_RENDER_LINES = 2000;

/** 超过这么多行的文件不做语法高亮(highlight.js 要把整个 hunk 过一遍)。 */
const MAX_HIGHLIGHT_LINES = 4000;

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

type Highlighter = (path: string, text: string) => string | null;
let loaded: Highlighter | null = null;
let loading: Promise<Highlighter> | null = null;

function loadHighlighter(): Promise<Highlighter> {
  loading ??= import("./fileRender.ts").then((module) => (loaded = module.highlightText));
  return loading;
}

/** 提前把 highlight.js 加载好(测试里让第一次渲染就带颜色);之后的 diff 一出来就是高亮的。 */
export async function preloadHighlighter(): Promise<void> {
  await loadHighlighter();
}

/**
 * highlight.js 很大,第一次要显示 diff 时才加载;加载完所有 diff 一起重新渲染成带颜色的。
 * 注意:高亮函数本身是函数,放进 `useState` 要包一层 `() =>`,否则 React 会把它当成惰性初始化函数去调用。
 */
function useHighlighter(): Highlighter | null {
  const [highlighter, setHighlighter] = useState<Highlighter | null>(() => loaded);
  useEffect(() => {
    if (loaded !== null) return setHighlighter(() => loaded);
    let live = true;
    void loadHighlighter().then((next) => live && setHighlighter(() => next));
    return () => {
      live = false;
    };
  }, []);
  return highlighter;
}

interface DiffBodyProps {
  readonly file: FileDiff;
  readonly mode: DiffMode;
  /** 给了就能点行号写评论;不给就只读。 */
  readonly review?: ReviewApi | undefined;
  /** hunk 头右边的操作按钮(源代码管理里的 暂存 / 丢弃 这个 hunk);第二个参数是 hunk 头那一整行。 */
  readonly hunkActions?: ((hunk: number, header: string) => ReactNode) | undefined;
}

const lineKey = (side: "old" | "new", line: number) => `${side}:${line}`;

function CommentEditor({
  onSave,
  onCancel,
}: {
  readonly onSave: (text: string) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState("");
  return (
    <div className={styles.editor}>
      <textarea
        autoFocus
        rows={3}
        value={text}
        placeholder={t("diffView.commentPlaceholder")}
        aria-label={t("diffView.commentPlaceholder")}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onCancel();
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && text.trim() !== "")
            onSave(text.trim());
        }}
      />
      <div className={styles.editorBar}>
        <Button
          size="xs"
          variant="primary"
          disabled={text.trim() === ""}
          onClick={() => onSave(text.trim())}
        >
          {t("diffView.addComment")}
        </Button>
        <Button size="xs" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  );
}

function Comments({
  comments,
  review,
}: {
  readonly comments: ReadonlyArray<ReviewComment>;
  readonly review: ReviewApi;
}) {
  const { t } = useTranslation();
  return (
    <>
      {comments.map((comment) => (
        <div key={comment.id} className={styles.comment} data-review-comment>
          <MessageSquarePlus size={13} strokeWidth={1.75} aria-hidden />
          <span className={styles.commentText}>{comment.text}</span>
          <Button
            size="xs"
            variant="ghost"
            icon
            aria-label={t("diffView.removeComment")}
            title={t("diffView.removeComment")}
            onClick={() => review.remove(comment.id)}
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </Button>
        </div>
      ))}
    </>
  );
}

/**
 * 一个文件的 diff 内容:统一或并排,带语法高亮;点行号可以对那一行写评论(评论列在行下面)。
 * hunk 头那一行可以挂操作按钮。
 */
export const DiffBody = memo(function DiffBody({ file, mode, review, hunkActions }: DiffBodyProps) {
  const { t } = useTranslation();
  const highlighter = useHighlighter();
  const [editing, setEditing] = useState<string | null>(null);
  const [limit, setLimit] = useState(INITIAL_RENDER_LINES);
  const html = useMemo(
    () =>
      highlighter === null || file.lines.length > MAX_HIGHLIGHT_LINES
        ? null
        : highlightDiffLines(file.lines, (text) => highlighter(file.path, text)),
    [highlighter, file],
  );
  // 词级差异:成对的删除 / 新增行里真正改动的片段(太大的文件不算)
  const marks = useMemo(
    () => (file.lines.length > MAX_HIGHLIGHT_LINES ? new Map() : intralineMarks(file.lines)),
    [file],
  );
  const htmlOf = useMemo(
    () => new Map(file.lines.map((line, i) => [line, html?.[i] ?? null])),
    [file, html],
  );
  const comments = useMemo(
    () => (review?.comments ?? []).filter((comment) => comment.path === file.path),
    [review?.comments, file.path],
  );
  const byKey = useMemo(() => {
    const map = new Map<string, ReviewComment[]>();
    for (const comment of comments) {
      const key = lineKey(comment.side, comment.line);
      map.set(key, [...(map.get(key) ?? []), comment]);
    }
    return map;
  }, [comments]);

  if (file.lines.length === 0)
    return (
      <div className={styles.note}>
        {file.binary
          ? t("diffView.binary")
          : file.status === "renamed"
            ? t("diffView.renamedOnly")
            : t("diffView.noContent")}
      </div>
    );

  const text = (line: DiffLine) => {
    const highlighted = htmlOf.get(line) ?? null;
    const ranges = marks.get(line);
    const markup =
      ranges === undefined ? highlighted : applyMarks(highlighted ?? escapeHtml(line.text), ranges);
    return markup === null ? (
      <span className={styles.text}>{line.kind === "hunk" ? line.text : line.text || " "}</span>
    ) : (
      <span className={styles.text} dangerouslySetInnerHTML={{ __html: markup || " " }} />
    );
  };
  const gutter = (line: DiffLine, number: number | null) => {
    const target = commentTarget(line);
    if (review === undefined || target === null)
      return <span className={styles.no}>{number ?? ""}</span>;
    return (
      <button
        type="button"
        className={`${styles.no} ${styles.commentable}`}
        title={t("diffView.comment")}
        aria-label={t("diffView.comment")}
        onClick={() => setEditing(lineKey(target.side, target.line))}
      >
        {number ?? ""}
      </button>
    );
  };
  const below = (line: DiffLine | null) => {
    const target = line === null ? null : commentTarget(line);
    if (target === null || review === undefined) return null;
    const key = lineKey(target.side, target.line);
    return (
      <>
        <Comments comments={byKey.get(key) ?? []} review={review} />
        {editing === key && (
          <CommentEditor
            onCancel={() => setEditing(null)}
            onSave={(value) => {
              review.add({
                path: file.path,
                side: target.side,
                line: target.line,
                text: value,
                snippet: line!.text,
              });
              setEditing(null);
            }}
          />
        )}
      </>
    );
  };
  const hunkRow = (line: DiffLine) => (
    <div className={styles.hunk} data-kind="hunk">
      <span className={styles.hunkText}>{line.text}</span>
      {line.hunk !== null && hunkActions?.(line.hunk, line.text)}
    </div>
  );

  const rest = file.lines.length - limit;
  const showRest =
    rest > 0 ? (
      <div className={styles.note} data-diff-rest>
        <Button size="xs" variant="outline" onClick={() => setLimit(Number.POSITIVE_INFINITY)}>
          {t("diffView.showRest", { count: rest })}
        </Button>
      </div>
    ) : null;

  if (mode === "split") {
    return (
      <>
        <div className={`${styles.lines} ${styles.split} selectable`}>
          {toSplitRows(file.lines.slice(0, limit)).map((row, index) =>
            row.kind === "full" ? (
              row.line.kind === "hunk" ? (
                <Fragment key={index}>{hunkRow(row.line)}</Fragment>
              ) : (
                <div key={index} className={styles.line} data-kind="meta">
                  <span className={styles.text}>{row.line.text}</span>
                </div>
              )
            ) : (
              <Fragment key={index}>
                <div className={styles.pair}>
                  {[row.left, row.right].map((cell, side) => (
                    <div
                      key={side}
                      className={styles.cell}
                      data-kind={cell?.kind ?? "empty"}
                      data-side={side === 0 ? "left" : "right"}
                    >
                      {cell !== null && (
                        <>
                          {gutter(cell, side === 0 ? cell.oldNo : cell.newNo)}
                          {text(cell)}
                        </>
                      )}
                    </div>
                  ))}
                </div>
                {below(row.right ?? row.left)}
                {row.left !== null &&
                  row.right !== null &&
                  row.left !== row.right &&
                  below(row.left)}
              </Fragment>
            ),
          )}
        </div>
        {showRest}
      </>
    );
  }
  return (
    <>
      <div className={`${styles.lines} selectable`}>
        {file.lines.slice(0, limit).map((line, index) =>
          line.kind === "hunk" ? (
            <Fragment key={index}>{hunkRow(line)}</Fragment>
          ) : (
            <Fragment key={index}>
              <div className={styles.line} data-kind={line.kind}>
                {gutter(line, line.oldNo)}
                {gutter(line, line.newNo)}
                {text(line)}
              </div>
              {below(line)}
            </Fragment>
          ),
        )}
      </div>
      {showRest}
    </>
  );
});
