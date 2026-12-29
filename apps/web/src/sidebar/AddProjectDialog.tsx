import type { DirectoryEntry, DirectoryListing, Project } from "@zulv/contracts";
import { ArrowUp, Folder, FolderGit2, Home } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import styles from "./AddProjectDialog.module.css";
import { isMacPlatform } from "../commands/shortcuts.ts";
import {
  asDirectory,
  filterEntries,
  initialDirectory,
  separatorOf,
  splitPathInput,
} from "./directoryInput.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";

const LIST_DEBOUNCE_MS = 120;

interface AddProjectDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: ReadonlyArray<Project>;
  readonly onAddProject: (path: string) => Promise<void>;
  /** 打开在另一个对话框之上（如设置页内）时传 true。 */
  readonly nested?: boolean;
}

export function AddProjectDialog({
  open,
  onOpenChange,
  projects,
  onAddProject,
  nested = false,
}: AddProjectDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      nested={nested}
      open={open}
      onOpenChange={onOpenChange}
      title={t("sidebar.addProject")}
      description={t("sidebar.addProjectDescription")}
    >
      <AddProjectForm
        projects={projects}
        onAddProject={onAddProject}
        onDone={() => onOpenChange(false)}
      />
    </Dialog>
  );
}

/** 路径栏 + 子目录列表:路径栏里最后一个分隔符之前是当前目录,之后是过滤词。 */
function AddProjectForm({
  projects,
  onAddProject,
  onDone,
}: {
  readonly projects: ReadonlyArray<Project>;
  readonly onAddProject: (path: string) => Promise<void>;
  readonly onDone: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => initialDirectory(projects));
  const [listing, setListing] = useState<DirectoryListing | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [highlight, setHighlight] = useState(-1);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestSeq = useRef(0);
  const mac = isMacPlatform();

  const { dir, filter } = splitPathInput(text);
  const separator = listing?.separator ?? separatorOf(text);

  useEffect(() => {
    if (dir === null) return;
    const seq = ++requestSeq.current;
    setLoading(true);
    const timer = setTimeout(() => {
      connection.request("listDirectory", { path: dir }).then(
        (result) => {
          if (seq !== requestSeq.current) return;
          setListing(result);
          setListError(null);
          setLoading(false);
        },
        (reason: unknown) => {
          if (seq !== requestSeq.current) return;
          setListError(errorText(reason));
          setLoading(false);
        },
      );
    }, LIST_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [dir]);

  const added = useMemo(() => new Set(projects.map((project) => project.rootPath)), [projects]);
  const visible = useMemo(
    () => (listing === null || listError !== null ? [] : filterEntries(listing.entries, filter)),
    [listing, listError, filter],
  );

  // 有过滤词时默认高亮第一项,没有时不高亮(↵ 直接添加当前路径)
  useEffect(() => setHighlight(filter === "" ? -1 : 0), [filter, listing]);
  useEffect(() => {
    listRef.current
      ?.querySelector("[data-highlighted='true']")
      ?.scrollIntoView({ block: "nearest" });
  }, [highlight]);

  const goTo = (path: string) => {
    setError(null);
    setText(asDirectory(path, separator));
    inputRef.current?.focus();
  };

  async function add() {
    const path = text.trim();
    if (path === "" || adding) return;
    setAdding(true);
    try {
      await onAddProject(path);
      onDone();
    } catch (reason) {
      setError(errorText(reason));
      setAdding(false);
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const target: DirectoryEntry | undefined = visible[highlight];
    if (event.key === "Enter") {
      event.preventDefault();
      if ((mac ? event.metaKey : event.ctrlKey) || target === undefined) void add();
      else goTo(target.path);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (visible.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((current) => (current + step + visible.length) % visible.length);
    } else if (event.key === "Tab" && !event.shiftKey && dir !== null) {
      const first = target ?? visible[0];
      if (first === undefined) return;
      event.preventDefault();
      goTo(first.path);
    }
  };

  const status = (() => {
    if (listError !== null) return listError;
    if (listing === null) return loading ? t("sidebar.directory.loading") : null;
    if (visible.length > 0) return null;
    return filter === "" ? t("sidebar.directory.empty") : t("sidebar.directory.noMatches");
  })();

  return (
    <div className={styles.root}>
      <div className={styles.pathRow}>
        <input
          ref={inputRef}
          autoFocus
          className={styles.path}
          placeholder={t("sidebar.pathPlaceholder")}
          value={text}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          onChange={(event) => {
            setError(null);
            setText(event.target.value);
          }}
          onKeyDown={onKeyDown}
        />
        <Button
          variant="ghost"
          icon
          aria-label={t("sidebar.directory.parent")}
          title={t("sidebar.directory.parent")}
          disabled={listing?.parent == null}
          onClick={() => listing?.parent != null && goTo(listing.parent)}
        >
          <ArrowUp size={15} strokeWidth={1.75} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          icon
          aria-label={t("sidebar.directory.home")}
          title={t("sidebar.directory.home")}
          disabled={listing === null}
          onClick={() => listing !== null && goTo(listing.home)}
        >
          <Home size={15} strokeWidth={1.75} aria-hidden />
        </Button>
      </div>
      <div className={styles.list} ref={listRef} data-loading={loading || undefined}>
        {visible.map((entry, index) => (
          <button
            key={entry.path}
            type="button"
            tabIndex={-1}
            className={styles.entry}
            data-highlighted={index === highlight}
            onClick={() => goTo(entry.path)}
          >
            {entry.isGit ? (
              <FolderGit2
                size={14}
                strokeWidth={1.75}
                className={styles.icon}
                aria-label={t("sidebar.directory.gitRepository")}
              />
            ) : (
              <Folder size={14} strokeWidth={1.75} className={styles.icon} aria-hidden />
            )}
            <span className={styles.name}>{entry.name}</span>
            {added.has(entry.path) && (
              <span className={styles.tag}>{t("sidebar.directory.alreadyAdded")}</span>
            )}
          </button>
        ))}
        {status !== null && <div className={styles.status}>{status}</div>}
        {listing?.truncated === true && (
          <div className={styles.status}>{t("sidebar.directory.truncated")}</div>
        )}
      </div>
      {error !== null && <div className="form-error">{error}</div>}
      <div className={styles.footer}>
        <span className={styles.hints}>
          {t("sidebar.directory.hints", { add: mac ? "⌘↵" : "Ctrl+↵" })}
        </span>
        <Button
          variant="primary"
          disabled={text.trim() === "" || adding}
          onClick={() => void add()}
        >
          {t("sidebar.add")}
        </Button>
      </div>
    </div>
  );
}
