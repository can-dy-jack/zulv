import type { GitStatus, WorkspaceEntry } from "@zulv/contracts";
import { ChevronRight, File, Folder, FolderOpen, RefreshCw } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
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
import styles from "./FileTree.module.css";

interface Listing {
  readonly entries: ReadonlyArray<WorkspaceEntry>;
  readonly truncated: boolean;
}

/** 看文件内容、切到别的标签页再回来时保留:展开了哪些目录、滚到哪(只在内存里,按线程)。 */
const saved = new Map<string, { expanded: ReadonlySet<string>; scrollTop: number }>();

const sameListing = (a: Listing | undefined, b: Listing) =>
  a !== undefined &&
  a.truncated === b.truncated &&
  a.entries.length === b.entries.length &&
  a.entries.every(
    (entry, index) =>
      entry.path === b.entries[index]!.path && entry.kind === b.entries[index]!.kind,
  );

/**
 * 右侧面板"文件"标签页里的目录树:工作目录逐层展开时才读那一层(RPC `listWorkspaceDirectory`,
 * 查的是 `@` 搜索那份索引,所以看不到被忽略的文件和空目录),点文件在同一个标签页里看内容。
 * Git 项目里有改动的文件带状态字母,里面有改动的目录带小点;Git 状态变了或跑完一轮就重读已展开的目录。
 */
export function FileTree({
  threadId,
  projectId,
  status,
  revision,
  onOpenFile,
}: {
  readonly threadId: string;
  readonly projectId: string;
  /** 不是 Git 项目、还没读到时是 null:只是没有改动标记。 */
  readonly status: GitStatus | null;
  /** 变了就重读目录(跑完的回合数:非 Git 项目没有状态可看)。 */
  readonly revision: number;
  readonly onOpenFile: (path: string) => void;
}) {
  const { t } = useTranslation();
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
  const marks = useMemo(() => gitFileMarks(status?.files ?? []), [status]);
  const signature = useMemo(
    () =>
      `${revision}|${status?.head ?? ""}|${(status?.files ?? []).map((f) => `${f.path}:${f.staged}:${f.unstaged}`).join("\n")}`,
    [status, revision],
  );

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    saved.set(threadId, { expanded, scrollTop: saved.get(threadId)?.scrollTop ?? 0 });
  }, [threadId, expanded]);
  // 目录读回来以后滚回上次的位置(只做一次)
  const scroller = useRef<HTMLDivElement>(null);
  const restored = useRef(false);
  useLayoutEffect(() => {
    if (restored.current || scroller.current === null || !listings.has("")) return;
    restored.current = true;
    scroller.current.scrollTop = saved.get(threadId)?.scrollTop ?? 0;
  }, [threadId, listings]);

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

  // 挂载时读根和记着的展开目录;之后 Git 状态变了(agent 改了文件、提交、切分支)或跑完一轮就重读,并丢掉索引缓存
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const refresh = seen.current !== null && seen.current !== signature;
    seen.current = signature;
    void fetchDirs(["", ...expandedRef.current], refresh);
  }, [signature, fetchDirs]);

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
                aria-label={t("fileTree.changed")}
                title={t("fileTree.changed")}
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
    <div className={styles.root} data-file-tree>
      <div className={styles.head}>
        <span className={styles.title}>{t("rightPanel.surface.file")}</span>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("fileTree.refresh")}
          title={t("fileTree.refresh")}
          onClick={() => void fetchDirs(["", ...expanded], true)}
        >
          <RefreshCw size={13} strokeWidth={1.75} aria-hidden />
        </Button>
      </div>
      <div
        ref={scroller}
        className={styles.list}
        onScroll={(event) => {
          const entry = saved.get(threadId);
          if (entry !== undefined) entry.scrollTop = event.currentTarget.scrollTop;
        }}
      >
        {root === undefined && error === null && (
          <div className={styles.note}>{t("common.loading")}</div>
        )}
        {root !== undefined && root.entries.length === 0 && (
          <div className={styles.note}>{t("fileTree.empty")}</div>
        )}
        {rows}
        {truncated && <div className={styles.note}>{t("fileTree.truncated")}</div>}
        {error !== null && <div className="form-error">{error}</div>}
      </div>
    </div>
  );
}
