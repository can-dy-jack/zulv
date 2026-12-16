import type { TurnDiff } from "@zulv/contracts";
import {
  ChevronRight,
  Columns2,
  FileText,
  ListTree,
  MessageSquareText,
  RefreshCw,
  Rows2,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import styles from "./DiffPanel.module.css";
import { Button } from "../ui/Button.tsx";
import { buildTreeRows, parsePatch, type FileDiff } from "./diffModel.ts";
import { loadDiffMode, saveDiffMode } from "./diffPrefs.ts";
import { DiffBody, type DiffMode } from "./DiffView.tsx";
import { useReview, type ReviewApi } from "./useReview.ts";

interface DiffPanelProps {
  /** 顶栏左边:看哪份改动的选择器。 */
  readonly scope: ReactNode;
  /** 加载补丁;调用方用 useCallback 固定身份,变了就重新加载。null:没有可看的,显示 `empty`。 */
  readonly load: (() => Promise<TurnDiff>) | null;
  readonly empty: string;
  /** 在文件标签页里打开这个文件;不给就没有这个按钮。 */
  readonly onOpenFile?: ((path: string) => void) | undefined;
}

const STATUS_LETTER = { added: "A", deleted: "D", renamed: "R", modified: "" } as const;

const FileSection = memo(function FileSection({
  file,
  mode,
  review,
  onOpenFile,
}: {
  readonly file: FileDiff;
  readonly mode: DiffMode;
  readonly review: ReviewApi;
  readonly onOpenFile: ((path: string) => void) | undefined;
}) {
  const { t } = useTranslation();
  const path = file.path === "" ? t("diff.untitled") : file.path;
  const slash = path.lastIndexOf("/");
  const letter = STATUS_LETTER[file.status];
  return (
    <details className={styles.file} data-diff-file={file.path} open>
      <summary className={styles.fileHead}>
        <ChevronRight size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
        <span
          className={styles.path}
          title={file.oldPath === null ? path : `${file.oldPath} → ${path}`}
        >
          {file.oldPath !== null && <span className={styles.dir}>{file.oldPath} → </span>}
          <span className={styles.dir}>{path.slice(0, slash + 1)}</span>
          {path.slice(slash + 1)}
        </span>
        {letter !== "" && (
          <span className={styles.status} data-status={file.status}>
            {letter}
          </span>
        )}
        <span className={styles.add}>+{file.additions}</span>
        <span className={styles.del}>−{file.deletions}</span>
        {onOpenFile !== undefined && file.status !== "deleted" && file.path !== "" && (
          <Button
            size="xs"
            variant="ghost"
            icon
            aria-label={t("diff.openFile")}
            title={t("diff.openFile")}
            onClick={(event) => {
              event.preventDefault();
              onOpenFile(file.path);
            }}
          >
            <FileText size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
      </summary>
      <DiffBody file={file} mode={mode} review={review} />
    </details>
  );
});

function FileTree({
  files,
  onPick,
}: {
  readonly files: ReadonlyArray<FileDiff>;
  readonly onPick: (file: FileDiff) => void;
}) {
  const rows = useMemo(() => buildTreeRows(files.map((file) => file.path)), [files]);
  return (
    <nav className={styles.tree} data-diff-tree>
      {rows.map((row) => {
        const file = row.file === null ? null : files[row.file]!;
        return file === null ? (
          <div key={row.key} className={styles.treeDir} style={{ paddingLeft: 8 + row.depth * 12 }}>
            {row.name}/
          </div>
        ) : (
          <button
            key={row.key}
            type="button"
            className={styles.treeFile}
            style={{ paddingLeft: 8 + row.depth * 12 }}
            onClick={() => onPick(file)}
          >
            <span className={styles.treeName}>{row.name}</span>
            <span className={styles.add}>+{file.additions}</span>
            <span className={styles.del}>−{file.deletions}</span>
          </button>
        );
      })}
    </nav>
  );
}

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly diff: TurnDiff };

/**
 * 右侧面板里的 diff 标签页:顶栏是范围选择、文件数和增删行数、统一 / 并排、文件树、刷新;
 * 下面按文件列出,带语法高亮;点行号可以对那一行写评论,攒好后一键放进输入框发给 agent。
 */
export function DiffPanel({ scope, load, empty, onOpenFile }: DiffPanelProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  const [mode, setMode] = useState<DiffMode>(loadDiffMode);
  const [tree, setTree] = useState(false);
  const review = useReview();
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    if (load === null) return;
    // 重新读(刷新、又结束了一轮)时先留着旧内容,免得闪一下
    setState((current) => (current.kind === "ready" ? current : { kind: "loading" }));
    load().then(
      (diff) => !cancelled && setState({ kind: "ready", diff }),
      (error: unknown) =>
        !cancelled &&
        setState({
          kind: "error",
          message: errorText(error),
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [load, reload]);

  const files = useMemo(
    () => (state.kind === "ready" ? parsePatch(state.diff.patch) : []),
    [state],
  );
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);
  const switchMode = (next: DiffMode) => {
    setMode(next);
    saveDiffMode(next);
  };
  const jumpTo = (file: FileDiff) => {
    const section = [
      ...(body.current?.querySelectorAll<HTMLDetailsElement>("[data-diff-file]") ?? []),
    ].find((element) => element.dataset["diffFile"] === file.path);
    if (section === undefined) return;
    section.open = true;
    section.scrollIntoView({ block: "start" });
  };

  return (
    <section className={styles.root}>
      <header className={styles.header}>
        <span className={styles.title}>
          {scope}
          {load !== null && state.kind === "ready" && files.length > 0 && (
            <span className={styles.summary}>
              {t("diff.fileCount", { count: files.length })}{" "}
              <span className={styles.add}>+{additions}</span>{" "}
              <span className={styles.del}>−{deletions}</span>
            </span>
          )}
        </span>
        <span className={styles.tools}>
          {review.comments.length > 0 && (
            <Button
              size="xs"
              variant="primary"
              onClick={() => review.send("the changes in this thread")}
              title={t("diffView.sendHint")}
            >
              <MessageSquareText size={13} strokeWidth={1.75} aria-hidden />
              {t("diffView.send", { count: review.comments.length })}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={t("diff.fileTree")}
            title={t("diff.fileTree")}
            aria-pressed={tree}
            disabled={files.length === 0}
            onClick={() => setTree((current) => !current)}
          >
            <ListTree size={14} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={mode === "split" ? t("diff.unified") : t("diff.split")}
            title={mode === "split" ? t("diff.unified") : t("diff.split")}
            onClick={() => switchMode(mode === "split" ? "unified" : "split")}
          >
            {mode === "split" ? (
              <Rows2 size={14} strokeWidth={1.75} aria-hidden />
            ) : (
              <Columns2 size={14} strokeWidth={1.75} aria-hidden />
            )}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={t("diff.refresh")}
            title={t("diff.refresh")}
            disabled={load === null}
            onClick={() => setReload((n) => n + 1)}
          >
            <RefreshCw size={14} strokeWidth={1.75} aria-hidden />
          </Button>
        </span>
      </header>
      <div className={styles.body} ref={body}>
        {load === null ? (
          <div className="empty">{empty}</div>
        ) : (
          <>
            {state.kind === "loading" && <div className="empty">{t("common.loading")}</div>}
            {state.kind === "error" && <div className="form-error">{state.message}</div>}
            {state.kind === "ready" && (
              <>
                {state.diff.truncated && <div className="form-error">{t("diff.truncated")}</div>}
                {files.length === 0 && <div className="empty">{t("diff.noChanges")}</div>}
                {tree && files.length > 0 && <FileTree files={files} onPick={jumpTo} />}
                {files.map((file, index) => (
                  <FileSection
                    key={`${index}:${file.path}`}
                    file={file}
                    mode={mode}
                    review={review}
                    onOpenFile={onOpenFile}
                  />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
