import type { TurnDiff } from "@zulv/contracts";
import { ChevronRight, RefreshCw } from "lucide-react";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import styles from "./DiffPanel.module.css";
import { Button } from "../ui/Button.tsx";

interface DiffPanelProps {
  /** 顶栏左边:看哪份改动的选择器。 */
  readonly scope: ReactNode;
  /** 加载补丁;调用方用 useCallback 固定身份,变了就重新加载。null:没有可看的,显示 `empty`。 */
  readonly load: (() => Promise<TurnDiff>) | null;
  readonly empty: string;
}

type LineKind = "add" | "del" | "ctx" | "hunk" | "meta";

export interface DiffLine {
  readonly kind: LineKind;
  readonly text: string;
  readonly oldNo: number | null;
  readonly newNo: number | null;
}

export interface FileDiff {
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
      current = { path: "", additions: 0, deletions: 0, lines: [] };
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

/** 一个文件的 diff 行(带新旧行号);源代码管理里展开一个文件时也用它。 */
export const DiffLines = memo(function DiffLines({
  lines,
}: {
  readonly lines: ReadonlyArray<DiffLine>;
}) {
  return (
    <div className={`${styles.lines} selectable`}>
      {lines.map((line, index) => (
        <div key={index} className={styles.line} data-kind={line.kind}>
          <span className={styles.no}>{line.oldNo ?? ""}</span>
          <span className={styles.no}>{line.newNo ?? ""}</span>
          <span className={styles.text}>{line.kind === "hunk" ? line.text : line.text || " "}</span>
        </div>
      ))}
    </div>
  );
});

const FileSection = memo(function FileSection({ file }: { readonly file: FileDiff }) {
  const { t } = useTranslation();
  const path = file.path === "" ? t("diff.untitled") : file.path;
  const slash = path.lastIndexOf("/");
  return (
    <details className={styles.file} open>
      <summary className={styles.fileHead}>
        <ChevronRight size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
        <span className={styles.path} title={path}>
          <span className={styles.dir}>{path.slice(0, slash + 1)}</span>
          {path.slice(slash + 1)}
        </span>
        <span className={styles.add}>+{file.additions}</span>
        <span className={styles.del}>−{file.deletions}</span>
      </summary>
      <DiffLines lines={file.lines} />
    </details>
  );
});

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly diff: TurnDiff };

/** 右侧面板里的 diff 标签页:顶栏是范围选择、文件数和增删行数、刷新,下面按文件列出。 */
export function DiffPanel({ scope, load, empty }: DiffPanelProps) {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: "loading" });
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let cancelled = false;
    if (load === null) return;
    setState({ kind: "loading" });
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
      </header>
      <div className={styles.body}>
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
                {files.map((file, index) => (
                  <FileSection key={`${index}:${file.path}`} file={file} />
                ))}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
