import type { TurnDiff } from "@zulv/contracts";
import { ChevronRight, X } from "lucide-react";
import { memo, useEffect, useMemo, useState } from "react";
import styles from "./DiffPanel.module.css";

interface DiffPanelProps {
  readonly runId: string;
  readonly load: (runId: string) => Promise<TurnDiff>;
  readonly onClose: () => void;
}

type LineKind = "add" | "del" | "ctx" | "hunk" | "meta";

interface DiffLine {
  readonly kind: LineKind;
  readonly text: string;
  readonly oldNo: number | null;
  readonly newNo: number | null;
}

interface FileDiff {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
  readonly lines: ReadonlyArray<DiffLine>;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const HIDDEN_HEADERS = /^(diff --git |index |--- |\+\+\+ )/;

/** 把 unified diff 按文件拆开,并给每行算出新旧行号。 */
export function parsePatch(patch: string): FileDiff[] {
  const files: Array<{ path: string; additions: number; deletions: number; lines: DiffLine[] }> =
    [];
  let current: (typeof files)[number] | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      current = {
        path: /^diff --git a\/.* b\/(.*)$/.exec(raw)?.[1] ?? raw.slice("diff --git ".length),
        additions: 0,
        deletions: 0,
        lines: [],
      };
      files.push(current);
      continue;
    }
    if (current === null) {
      if (raw === "") continue;
      current = { path: "改动", additions: 0, deletions: 0, lines: [] };
      files.push(current);
    }
    if (HIDDEN_HEADERS.test(raw)) continue;
    const hunk = HUNK.exec(raw);
    if (hunk !== null) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      current.lines.push({ kind: "hunk", text: raw, oldNo: null, newNo: null });
    } else if (raw.startsWith("+")) {
      current.additions += 1;
      current.lines.push({ kind: "add", text: raw.slice(1), oldNo: null, newNo: newNo++ });
    } else if (raw.startsWith("-")) {
      current.deletions += 1;
      current.lines.push({ kind: "del", text: raw.slice(1), oldNo: oldNo++, newNo: null });
    } else if (
      raw.startsWith("\\") ||
      /^(new|deleted) file mode|^(rename|similarity|Binary)/.test(raw)
    ) {
      current.lines.push({ kind: "meta", text: raw, oldNo: null, newNo: null });
    } else if (raw.startsWith(" ")) {
      current.lines.push({ kind: "ctx", text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
    }
  }
  return files;
}

const FileSection = memo(function FileSection({ file }: { readonly file: FileDiff }) {
  const slash = file.path.lastIndexOf("/");
  return (
    <details className={styles.file} open>
      <summary className={styles.fileHead}>
        <ChevronRight size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
        <span className={styles.path} title={file.path}>
          <span className={styles.dir}>{file.path.slice(0, slash + 1)}</span>
          {file.path.slice(slash + 1)}
        </span>
        <span className={styles.add}>+{file.additions}</span>
        <span className={styles.del}>−{file.deletions}</span>
      </summary>
      <div className={`${styles.lines} selectable`}>
        {file.lines.map((line, index) => (
          <div key={index} className={styles.line} data-kind={line.kind}>
            <span className={styles.no}>{line.oldNo ?? ""}</span>
            <span className={styles.no}>{line.newNo ?? ""}</span>
            <span className={styles.text}>
              {line.kind === "hunk" ? line.text : line.text || " "}
            </span>
          </div>
        ))}
      </div>
    </details>
  );
});

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly diff: TurnDiff };

export function DiffPanel({ runId, load, onClose }: DiffPanelProps) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    load(runId).then(
      (diff) => !cancelled && setState({ kind: "ready", diff }),
      (error: unknown) =>
        !cancelled &&
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [runId, load]);

  const files = useMemo(
    () => (state.kind === "ready" ? parsePatch(state.diff.patch) : []),
    [state],
  );
  const additions = files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = files.reduce((sum, file) => sum + file.deletions, 0);

  return (
    <aside className={styles.root}>
      <header className={styles.header}>
        <span className={styles.title}>
          本轮改动
          {state.kind === "ready" && files.length > 0 && (
            <span className={styles.summary}>
              {files.length} 个文件 <span className={styles.add}>+{additions}</span>{" "}
              <span className={styles.del}>−{deletions}</span>
            </span>
          )}
        </span>
        <button
          type="button"
          className={styles.close}
          aria-label="关闭"
          title="关闭"
          onClick={onClose}
        >
          <X size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </header>
      <div className={styles.body}>
        {state.kind === "loading" && <div className="empty">加载中…</div>}
        {state.kind === "error" && <div className="form-error">{state.message}</div>}
        {state.kind === "ready" && (
          <>
            {state.diff.truncated && <div className="form-error">补丁过大,已截断显示</div>}
            {files.length === 0 && <div className="empty">本轮没有文件改动</div>}
            {files.map((file, index) => (
              <FileSection key={`${index}:${file.path}`} file={file} />
            ))}
          </>
        )}
      </div>
    </aside>
  );
}
