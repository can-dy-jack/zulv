import type { GitStatus, WorkspaceEntry } from "@zulv/contracts";
import { ChevronRight, File, Folder, FolderOpen, RefreshCw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { gitFileMarks, statusLetter } from "./gitRows.ts";
import styles from "./GitFiles.module.css";

interface Listing {
  readonly entries: ReadonlyArray<WorkspaceEntry>;
  readonly truncated: boolean;
}

/** 切到别的标签页再回来时保留:区开没开、展开了哪些目录(只在内存里,按线程)。 */
const saved = new Map<string, { readonly open: boolean; readonly expanded: ReadonlySet<string> }>();

const sameListing = (a: Listing | undefined, b: Listing) =>
  a !== undefined &&
  a.truncated === b.truncated &&
  a.entries.length === b.entries.length &&
  a.entries.every(
    (entry, index) =>
      entry.path === b.entries[index]!.path && entry.kind === b.entries[index]!.kind,
  );

/**
 * 源代码管理里默认收起的"文件"区:工作目录的目录树,逐层展开时才读那一层(RPC `listWorkspaceDirectory`,
 * 查的是 `@` 搜索那份索引,所以看不到被忽略的文件和空目录),点文件在文件标签页里打开。
 * 有改动的文件带状态字母,里面有改动的目录带小点;Git 状态变了(`status` 的签名变了)就重读已展开的目录。
 */
export function GitFiles({
  threadId,
  projectId,
  status,
  onOpenFile,
}: {
  readonly threadId: string;
  readonly projectId: string;
  readonly status: GitStatus;
  readonly onOpenFile: (path: string) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(() => saved.get(threadId)?.open ?? false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => saved.get(threadId)?.expanded ?? new Set(),
  );
  const [listings, setListings] = useState<ReadonlyMap<string, Listing>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const live = useRef(true);
  const sequence = useRef(0);
  const latest = useRef(new Map<string, number>());
  const inflight = useRef(new Set<string>());
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const marks = useMemo(() => gitFileMarks(status.files), [status.files]);
  const signature = useMemo(
    () =>
      `${status.head ?? ""}|${status.files.map((f) => `${f.path}:${f.staged}:${f.unstaged}`).join("\n")}`,
    [status],
  );

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    saved.set(threadId, { open, expanded });
  }, [threadId, open, expanded]);

  /** 读这些目录;`refresh` 时只有第一个请求带上(重建索引),其余等它回来再读,免得重复建。 */
  const fetchDirs = useCallback(
    async (paths: ReadonlyArray<string>, refresh: boolean) => {
      const [first, ...rest] = paths;
      if (first === undefined) return;
      const request = async (path: string, fresh: boolean) => {
        const mine = ++sequence.current;
        latest.current.set(path, mine);
        try {
          const result = await connection.request("listWorkspaceDirectory", {
            projectId,
            threadId,
            path,
            ...(fresh ? { refresh: true } : {}),
          });
          return { path, mine, result, failure: null };
        } catch (reason) {
          return { path, mine, result: null, failure: errorText(reason) };
        }
      };
      const head = await request(first, refresh);
      const settled = [head, ...(await Promise.all(rest.map((path) => request(path, false))))];
      if (!live.current) return;
      const fresh = settled.filter((item) => latest.current.get(item.path) === item.mine);
      setListings((current) => {
        let next: Map<string, Listing> | null = null;
        for (const item of fresh) {
          if (item.result === null || sameListing(current.get(item.path), item.result)) continue;
          next ??= new Map(current);
          next.set(item.path, item.result);
        }
        return next ?? current;
      });
      setError(fresh.find((item) => item.failure !== null)?.failure ?? null);
    },
    [projectId, threadId],
  );

  // 打开时读根和记着的展开目录;打开期间 Git 状态变了(agent 改了文件、提交、切分支)就重读,并丢掉索引缓存
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      seen.current = null;
      return;
    }
    const refresh = seen.current !== null && seen.current !== signature;
    seen.current = signature;
    void fetchDirs(["", ...expandedRef.current], refresh);
  }, [open, signature, fetchDirs]);

  const toggle = (path: string) => {
    const next = new Set(expanded);
    if (next.delete(path)) return setExpanded(next);
    next.add(path);
    setExpanded(next);
    if (!listings.has(path) && !inflight.current.has(path)) {
      inflight.current.add(path);
      void fetchDirs([path], false).finally(() => inflight.current.delete(path));
    }
  };

  const rows: ReactNode[] = [];
  const walk = (directory: string, depth: number) => {
    const listing = listings.get(directory);
    const indent = { "--depth": depth } as CSSProperties;
    if (listing === undefined) {
      if (directory !== "" && error === null)
        rows.push(
          <div key={`${directory}:loading`} className={styles.note} style={indent}>
            {t("common.loading")}
          </div>,
        );
      return;
    }
    for (const entry of listing.entries) {
      const name = entry.path.slice(directory === "" ? 0 : directory.length + 1);
      if (entry.kind === "directory") {
        const isOpen = expanded.has(entry.path);
        rows.push(
          <button
            key={entry.path}
            type="button"
            className={styles.row}
            style={indent}
            aria-expanded={isOpen}
            data-kind="directory"
            title={entry.path}
            onClick={() => toggle(entry.path)}
          >
            <ChevronRight
              size={14}
              strokeWidth={1.75}
              className={styles.chevron}
              data-open={isOpen || undefined}
              aria-hidden
            />
            {isOpen ? (
              <FolderOpen size={14} strokeWidth={1.75} className={styles.icon} aria-hidden />
            ) : (
              <Folder size={14} strokeWidth={1.75} className={styles.icon} aria-hidden />
            )}
            <span className={styles.name}>{name}</span>
            {marks.dirChanged(entry.path) && (
              <span
                className={styles.dot}
                role="img"
                aria-label={t("gitPanel.fileChanged")}
                title={t("gitPanel.fileChanged")}
              />
            )}
          </button>,
        );
        if (isOpen) walk(entry.path, depth + 1);
        continue;
      }
      const kind = marks.fileKind(entry.path);
      rows.push(
        <button
          key={entry.path}
          type="button"
          className={styles.row}
          style={indent}
          data-kind="file"
          title={entry.path}
          onClick={() => onOpenFile(entry.path)}
        >
          <span className={styles.chevron} aria-hidden />
          <File size={14} strokeWidth={1.75} className={styles.icon} aria-hidden />
          <span className={styles.name}>{name}</span>
          {kind !== null && (
            <span className={styles.letter} data-kind={kind}>
              {statusLetter(kind)}
            </span>
          )}
        </button>,
      );
    }
  };
  walk("", 0);
  const root = listings.get("");
  const truncated = [...listings.values()].some((listing) => listing.truncated);

  return (
    <section className={styles.root} data-git-files>
      <div className={styles.header}>
        <button
          type="button"
          className={styles.head}
          aria-expanded={open}
          onClick={() => setOpen((current) => !current)}
        >
          <ChevronRight
            size={14}
            strokeWidth={1.75}
            className={styles.headChevron}
            data-open={open || undefined}
            aria-hidden
          />
          {t("gitPanel.files")}
        </button>
        {open && (
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("gitPanel.filesRefresh")}
            title={t("gitPanel.filesRefresh")}
            onClick={() => void fetchDirs(["", ...expanded], true)}
          >
            <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
      </div>
      {open && (
        <>
          {root === undefined && error === null && (
            <div className={styles.note}>{t("common.loading")}</div>
          )}
          {root !== undefined && root.entries.length === 0 && (
            <div className={styles.note}>{t("gitPanel.filesEmpty")}</div>
          )}
          {rows}
          {truncated && <div className={styles.note}>{t("gitPanel.filesTruncated")}</div>}
          {error !== null && <div className="form-error">{error}</div>}
        </>
      )}
    </section>
  );
}
