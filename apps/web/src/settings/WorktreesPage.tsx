import { isScratchProject, type ManagedWorktree, type Project } from "@zulv/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  Check,
  CheckCircle2,
  ChevronRight,
  ExternalLink,
  FolderGit2,
  GitBranch,
  HardDrive,
  MessageSquarePlus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { rememberNewThreadProject } from "../new-thread/defaultTarget.ts";
import { useConnectionStatus, useScopes, useServerInfo, useStore } from "../state/hooks.ts";
import { connection, shell } from "../state/runtime.ts";
import { Alert } from "../ui/Alert.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Select } from "../ui/Select.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { formatBytes } from "./InstallProgress.tsx";
import { closeSettings, consumePendingWorktreeProject, openSettings } from "./openSettings.ts";
import { SettingsRow } from "./primitives.tsx";
import styles from "./WorktreesPage.module.css";

type SettingField = "worktreeSetup" | "worktreeCopy" | "worktreeTeardown";

export type WorktreeStatusFilter = "all" | "inUse" | "cleanable" | "modified";

export type ProjectHookKind = "setup" | "copy" | "teardown";

const CLEANUP_DAYS = [0, 1, 3, 7, 14, 30, 90];
const WORKTREE_SEARCH_THRESHOLD = 4;
const PROJECT_SEARCH_THRESHOLD = 4;

const ENV_VARS = [
  { name: "$ZULV_PROJECT_ROOT", labelKey: "worktrees.envProjectRoot" },
  { name: "$ZULV_WORKTREE_PATH", labelKey: "worktrees.envWorktreePath" },
  { name: "$ZULV_WORKTREE_ID", labelKey: "worktrees.envWorktreeId" },
  { name: "$ZULV_PORT", labelKey: "worktrees.envPort" },
] as const;

/** 未被对话使用、没有未提交改动且没有领先提交的 worktree 可安全自动/一键清理。 */
export function isCleanableWorktree(item: ManagedWorktree): boolean {
  return !item.inUse && item.changedFiles === 0 && item.commitsAhead === 0;
}

/** 含有未提交改动或独有提交的 worktree。 */
export function isModifiedWorktree(item: ManagedWorktree): boolean {
  return item.changedFiles > 0 || item.commitsAhead > 0;
}

/** 按最近活跃时间降序排列 worktree（时间相同再按分支和路径稳定排序）。 */
export function sortWorktrees(items: readonly ManagedWorktree[]): ManagedWorktree[] {
  return [...items].sort((a, b) => {
    const diff = Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
    if (Number.isFinite(diff) && diff !== 0) return diff;
    return a.branch.localeCompare(b.branch) || a.path.localeCompare(b.path);
  });
}

/** 按状态、项目与关键词筛选 worktree。 */
export function filterWorktrees(
  items: readonly ManagedWorktree[],
  options: {
    readonly status: WorktreeStatusFilter;
    readonly projectId: string;
    readonly query: string;
  },
): ManagedWorktree[] {
  const needle = options.query.trim().toLowerCase();
  return items.filter((item) => {
    if (options.projectId !== "all" && item.projectId !== options.projectId) return false;
    if (options.status === "inUse" && !item.inUse) return false;
    if (options.status === "cleanable" && !isCleanableWorktree(item)) return false;
    if (options.status === "modified" && !isModifiedWorktree(item)) return false;
    if (needle === "") return true;
    return (
      item.branch.toLowerCase().includes(needle) ||
      item.projectName.toLowerCase().includes(needle) ||
      item.path.toLowerCase().includes(needle)
    );
  });
}

/** 列出一个 Git 项目已配置的 worktree 自动化项（用于在折叠摘要上展示）。 */
export function configuredProjectHooks(project: Project): ProjectHookKind[] {
  const hooks: ProjectHookKind[] = [];
  if (project.worktreeSetup !== undefined && project.worktreeSetup.trim() !== "") {
    hooks.push("setup");
  }
  if (project.worktreeCopy !== undefined && project.worktreeCopy.trim() !== "") {
    hooks.push("copy");
  }
  if (project.worktreeTeardown !== undefined && project.worktreeTeardown.trim() !== "") {
    hooks.push("teardown");
  }
  return hooks;
}

/** 汇总已返回的磁盘占用字节数，以及是否全部计算完成。 */
export function summarizeWorktreeDisk(
  items: readonly ManagedWorktree[],
  sizes: ReadonlyMap<string, number | null>,
): { readonly total: number; readonly complete: boolean; readonly knownCount: number } {
  let total = 0;
  let knownCount = 0;
  for (const item of items) {
    const bytes = sizes.get(item.path);
    if (bytes != null) {
      total += bytes;
      knownCount += 1;
    }
  }
  return { total, complete: items.length > 0 && knownCount === items.length, knownCount };
}

/** 可点击复制的环境变量胶囊。 */
function EnvVarChip({
  name,
  description,
}: {
  readonly name: string;
  readonly description: string;
}) {
  const [copied, copy] = useCopied();
  return (
    <button
      type="button"
      className={styles.envChip}
      data-copied={copied ? "true" : undefined}
      title={`${name} — ${description}`}
      onClick={() => copy(name)}
    >
      <code className={styles.envCode}>{name}</code>
      <span className={styles.envDesc}>{description}</span>
      <CopyIcon copied={copied} size={11} />
    </button>
  );
}

/** 项目的 worktree 文本设置：支持编辑态保存/取消、失焦自动保存、快捷键保存以及已保存反馈。 */
function ProjectSettingField({
  project,
  field,
  placeholder,
  multiline = false,
}: {
  readonly project: Project;
  readonly field: SettingField;
  readonly placeholder: string;
  readonly multiline?: boolean;
}) {
  const { t } = useTranslation();
  const savedValue = project[field] ?? "";
  const [draft, setDraft] = useState(savedValue);
  const [saving, setSaving] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevSavedRef = useRef(savedValue);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(savedTimerRef.current), []);

  useEffect(() => {
    if (prevSavedRef.current !== savedValue) {
      prevSavedRef.current = savedValue;
      setDraft(savedValue);
      setError(null);
    }
  }, [savedValue]);

  const trimmed = draft.trim();
  const dirty = trimmed !== savedValue;

  const commit = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    setError(null);
    try {
      await shell.updateProject({ projectId: project.id, [field]: trimmed });
      setDraft(trimmed);
      setSavedFeedback(true);
      clearTimeout(savedTimerRef.current);
      savedTimerRef.current = setTimeout(() => setSavedFeedback(false), 1800);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    setDraft(savedValue);
    setError(null);
  };

  return (
    <div className={styles.fieldWrap}>
      {multiline ? (
        <textarea
          value={draft}
          rows={3}
          disabled={saving}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value);
            setSavedFeedback(false);
            if (error !== null) setError(null);
          }}
          onBlur={() => {
            if (dirty) void commit();
          }}
          onKeyDown={(event) => {
            if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
              event.preventDefault();
              void commit();
            } else if (event.key === "Escape") {
              event.stopPropagation();
              reset();
              event.currentTarget.blur();
            }
          }}
        />
      ) : (
        <input
          value={draft}
          disabled={saving}
          placeholder={placeholder}
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value);
            setSavedFeedback(false);
            if (error !== null) setError(null);
          }}
          onBlur={() => {
            if (dirty) void commit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void commit();
            } else if (event.key === "Escape") {
              event.stopPropagation();
              reset();
              event.currentTarget.blur();
            }
          }}
        />
      )}

      {(dirty || savedFeedback) && (
        <div className={styles.fieldFooter}>
          {dirty ? (
            <>
              <Button
                size="xs"
                variant="primary"
                disabled={saving}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void commit()}
              >
                {t("worktrees.save")}
              </Button>
              <Button
                size="xs"
                variant="ghost"
                disabled={saving}
                onMouseDown={(event) => event.preventDefault()}
                onClick={reset}
              >
                {t("common.cancel")}
              </Button>
            </>
          ) : (
            <span className={styles.savedHint} role="status">
              <Check size={12} strokeWidth={2.2} aria-hidden />
              <span>{t("worktrees.saved")}</span>
            </span>
          )}
        </div>
      )}
      {error !== null && (
        <div className="form-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

interface WorktreeRowProps {
  readonly item: ManagedWorktree;
  readonly project: Project | undefined;
  readonly size: number | null | undefined;
  readonly loadingSizes: boolean;
  readonly canWrite: boolean;
  readonly confirming: boolean;
  readonly removing: boolean;
  readonly usedByThreads: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly onOpenThread: (threadId: string) => void;
  readonly onStartThread: (item: ManagedWorktree) => void;
  readonly onRequestConfirm: () => void;
  readonly onClearConfirm: () => void;
  readonly onDeleteDirect: () => void;
  readonly onRequestDirtyDelete: () => void;
}

function WorktreeRow({
  item,
  project,
  size,
  loadingSizes,
  canWrite,
  confirming,
  removing,
  usedByThreads,
  onOpenThread,
  onStartThread,
  onRequestConfirm,
  onClearConfirm,
  onDeleteDirect,
  onRequestDirtyDelete,
}: WorktreeRowProps) {
  const { t } = useTranslation();
  const { formatDateTime, formatTimestamp } = useDateTimeFormat();
  const [copied, copy] = useCopied();
  const dirty = isModifiedWorktree(item);
  const primaryThread = usedByThreads[0];

  return (
    <div className={styles.wtRow} data-worktree-row={item.branch}>
      <div className={styles.wtMain}>
        <div className={styles.wtTopLine}>
          <GitBranch size={14} strokeWidth={1.85} className={styles.branchIcon} aria-hidden />
          <span className={styles.branchName} title={item.branch}>
            {item.branch}
          </span>
          {item.inUse && (
            <span className={styles.statusPill} data-tone="ok">
              <span className={styles.statusDot} aria-hidden />
              <span>{t("worktrees.inUse")}</span>
            </span>
          )}
          {!item.inUse && !dirty && (
            <span className={styles.statusPill} data-tone="muted">
              {t("worktrees.clean")}
            </span>
          )}
          {item.changedFiles > 0 && (
            <span className={styles.statusPill} data-tone="warn">
              {t("worktrees.changedFiles", { count: item.changedFiles })}
            </span>
          )}
          {item.commitsAhead > 0 && (
            <span className={styles.statusPill} data-tone="accent">
              {t("worktrees.commitsAhead", { count: item.commitsAhead })}
            </span>
          )}
        </div>

        <div className={styles.wtMetaLine}>
          <span className={styles.wtProject}>
            {project !== undefined && <ProjectIcon project={project} size={13} />}
            <span>{item.projectName}</span>
          </span>
          <span className={styles.metaSep} aria-hidden>
            ·
          </span>
          <span title={formatDateTime(item.lastActivityAt)}>
            {t("worktrees.lastUsed", { time: formatTimestamp(item.lastActivityAt) })}
          </span>
          {(size != null || loadingSizes) && (
            <>
              <span className={styles.metaSep} aria-hidden>
                ·
              </span>
              <span className={styles.wtSize}>
                {size != null ? formatBytes(size) : t("worktrees.calculating")}
              </span>
            </>
          )}
          {usedByThreads.length > 1 && (
            <>
              <span className={styles.metaSep} aria-hidden>
                ·
              </span>
              <span>{t("worktrees.sharedThreads", { count: usedByThreads.length })}</span>
            </>
          )}
          <Button
            size="xs"
            variant="ghost"
            icon
            className={styles.copyPathBtn}
            aria-label={t("worktrees.copyPath")}
            title={`${t("worktrees.copyPath")}: ${item.path}`}
            onClick={() => copy(item.path)}
          >
            <CopyIcon copied={copied} size={11} />
          </Button>
        </div>
      </div>

      <div className={styles.wtActions}>
        {item.inUse && primaryThread !== undefined && (
          <Button
            size="xs"
            variant="ghost"
            title={primaryThread.title || undefined}
            onClick={() => onOpenThread(primaryThread.id)}
          >
            <ExternalLink size={12} strokeWidth={1.8} aria-hidden />
            <span>{t("worktrees.openThread")}</span>
          </Button>
        )}
        {canWrite && (
          <Button size="xs" variant="ghost" onClick={() => onStartThread(item)}>
            <MessageSquarePlus size={12} strokeWidth={1.8} aria-hidden />
            <span>{t("worktrees.newThread")}</span>
          </Button>
        )}
        {!item.inUse && (
          <Button
            size="xs"
            variant={confirming ? "danger" : "ghost"}
            className={confirming ? undefined : styles.deleteBtn}
            disabled={removing}
            onClick={() => {
              if (dirty) {
                onRequestDirtyDelete();
              } else if (confirming) {
                onDeleteDirect();
              } else {
                onRequestConfirm();
              }
            }}
            onBlur={confirming ? onClearConfirm : undefined}
          >
            <Trash2 size={12} strokeWidth={1.8} aria-hidden />
            <span>{confirming ? t("worktrees.confirmRemoveClean") : t("common.delete")}</span>
          </Button>
        )}
      </div>
    </div>
  );
}

/** Worktree 设置（仅 admin 可见）：顶部总览、Worktree 存储管理与自动清理、按项目的隔离配置。 */
export function WorktreesPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const { shell: snapshot } = useStore(shell.store);
  const connected = useConnectionStatus() === "open";
  const canWrite = useScopes().has("write");
  const navigate = useNavigate();

  const [items, setItems] = useState<ReadonlyArray<ManagedWorktree>>([]);
  const [sizes, setSizes] = useState<ReadonlyMap<string, number | null>>(new Map());
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingSizes, setLoadingSizes] = useState(false);
  const [cleanupDays, setCleanupDays] = useState<number | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [confirmingPath, setConfirmingPath] = useState<string | null>(null);
  const [dirtyDeleteTarget, setDirtyDeleteTarget] = useState<ManagedWorktree | null>(null);
  const [removingPath, setRemovingPath] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<WorktreeStatusFilter>("all");
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [wtQuery, setWtQuery] = useState("");
  const [projectQuery, setProjectQuery] = useState("");

  const reqSeqRef = useRef(0);
  const projectRefs = useRef(new Map<string, HTMLDivElement>());

  const gitProjects = useMemo(
    () => snapshot.projects.filter((project) => project.isGit && !isScratchProject(project)),
    [snapshot.projects],
  );

  const projectMap = useMemo(
    () => new Map(snapshot.projects.map((project) => [project.id, project])),
    [snapshot.projects],
  );

  const threadsByWorktreePath = useMemo(() => {
    const map = new Map<string, { readonly id: string; readonly title: string }[]>();
    for (const entry of snapshot.threads) {
      const path = entry.thread.worktree?.path;
      if (path === undefined) continue;
      const list = map.get(path) ?? [];
      list.push({ id: entry.thread.id, title: entry.thread.title });
      map.set(path, list);
    }
    return map;
  }, [snapshot.threads]);

  // 展开的项目 id 集合：若从项目设置页点跳转进来，则自动展开并定位到该项目；否则仅 1 个项目时默认展开
  const initialPendingRef = useRef<string | null | undefined>(undefined);
  if (initialPendingRef.current === undefined) {
    initialPendingRef.current = consumePendingWorktreeProject();
  }
  const initialPending = initialPendingRef.current;
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => {
    if (initialPending !== null) return new Set([initialPending]);
    return gitProjects.length === 1 ? new Set([gitProjects[0]!.id]) : new Set();
  });
  const [scrollTargetId, setScrollTargetId] = useState<string | null>(() => initialPending);

  useEffect(() => {
    if (scrollTargetId === null) return;
    const node = projectRefs.current.get(scrollTargetId);
    if (node !== undefined) {
      node.scrollIntoView({ block: "nearest", behavior: "smooth" });
      setScrollTargetId(null);
    }
  }, [scrollTargetId, gitProjects]);

  useEffect(() => {
    if (connected) setError(null);
  }, [connected]);

  const refresh = useCallback(() => {
    if (!connected) return;
    const seq = ++reqSeqRef.current;
    setError(null);
    setRefreshing(true);
    setLoadingSizes(true);

    connection.request("listWorktrees").then(
      (next) => {
        if (seq !== reqSeqRef.current) return;
        setItems(sortWorktrees(next));
        setLoaded(true);
        setRefreshing(false);
      },
      (reason: unknown) => {
        if (seq !== reqSeqRef.current) return;
        setError(errorText(reason));
        setRefreshing(false);
      },
    );

    // 目录大小统计需要遍历文件系统，异步随后补上
    connection.request("getWorktreeUsage").then(
      (usage) => {
        if (seq !== reqSeqRef.current) return;
        setSizes(new Map(usage.map((entry) => [entry.path, entry.bytes])));
        setLoadingSizes(false);
      },
      () => {
        if (seq !== reqSeqRef.current) return;
        setLoadingSizes(false);
      },
    );
  }, [connected]);

  useEffect(refresh, [refresh]);

  useEffect(() => {
    if (!connected) return;
    connection.request("getServerSettings").then(
      (settings) => setCleanupDays(settings.worktreeCleanupDays),
      () => {},
    );
  }, [connected]);

  const inUseCount = useMemo(() => items.filter((item) => item.inUse).length, [items]);
  const cleanableCount = useMemo(() => items.filter(isCleanableWorktree).length, [items]);
  const modifiedCount = useMemo(() => items.filter(isModifiedWorktree).length, [items]);
  const diskSummary = useMemo(() => summarizeWorktreeDisk(items, sizes), [items, sizes]);

  const worktreeProjects = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items) {
      if (!map.has(item.projectId)) map.set(item.projectId, item.projectName);
    }
    return [...map.entries()].map(([id, name]) => ({ id, name }));
  }, [items]);

  const effectiveProjectFilter =
    projectFilter === "all" || worktreeProjects.some((p) => p.id === projectFilter)
      ? projectFilter
      : "all";

  const visibleWorktrees = useMemo(
    () =>
      filterWorktrees(items, {
        status: statusFilter,
        projectId: effectiveProjectFilter,
        query: wtQuery,
      }),
    [items, statusFilter, effectiveProjectFilter, wtQuery],
  );

  const visibleGitProjects = useMemo(() => {
    const needle = projectQuery.trim().toLowerCase();
    if (needle === "") return gitProjects;
    return gitProjects.filter(
      (project) =>
        project.name.toLowerCase().includes(needle) ||
        project.rootPath.toLowerCase().includes(needle),
    );
  }, [gitProjects, projectQuery]);

  if (info === null || !info.scopes.includes("admin")) return null;

  const toggleProject = (projectId: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      return next;
    });
  };

  const setMode = async (project: Project, value: "local" | "worktree") => {
    setError(null);
    try {
      await shell.updateProject({ projectId: project.id, defaultThreadMode: value });
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const saveDays = async (days: number) => {
    setError(null);
    try {
      setCleanupDays(
        (await connection.request("updateServerSettings", { worktreeCleanupDays: days }))
          .worktreeCleanupDays,
      );
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const cleanNow = async () => {
    setConfirmCleanup(false);
    setError(null);
    setNotice(null);
    setCleaning(true);
    try {
      const { removed, kept } = await connection.request("cleanupWorktrees");
      setNotice(t("worktrees.cleanupDone", { removed: removed.length, kept }));
      refresh();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setCleaning(false);
    }
  };

  const remove = async (item: ManagedWorktree) => {
    setError(null);
    setConfirmingPath(null);
    setDirtyDeleteTarget(null);
    setRemovingPath(item.path);
    try {
      await connection.request("removeWorktree", { path: item.path });
      refresh();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setRemovingPath(null);
    }
  };

  const startThread = (item: ManagedWorktree) => {
    closeSettings();
    rememberNewThreadProject(item.projectId);
    void navigate({
      to: "/new",
      search: { project: item.projectId, worktree: true, reuse: item.path },
    });
  };

  const openThread = (threadId: string) => {
    closeSettings();
    void navigate({ to: "/threads/$threadId", params: { threadId } });
  };

  const daysLabel = (value: number) =>
    value === 0 ? t("threadSettings.off") : t("threadSettings.days", { count: value });
  const dayChoices =
    cleanupDays === null || CLEANUP_DAYS.includes(cleanupDays)
      ? CLEANUP_DAYS
      : [...CLEANUP_DAYS, cleanupDays];

  const altKey = isMacPlatform() ? "⌘↵" : "Ctrl+↵";
  const showWorktreeSearch = items.length >= WORKTREE_SEARCH_THRESHOLD || wtQuery !== "";
  const showProjectSearch = gitProjects.length >= PROJECT_SEARCH_THRESHOLD || projectQuery !== "";
  const hasWorktreeFilters =
    statusFilter !== "all" || effectiveProjectFilter !== "all" || wtQuery.trim() !== "";

  const diskText = !loaded
    ? "—"
    : items.length === 0
      ? "0 B"
      : diskSummary.complete
        ? formatBytes(diskSummary.total)
        : loadingSizes
          ? t("worktrees.calculating")
          : diskSummary.knownCount > 0
            ? formatBytes(diskSummary.total)
            : "—";

  const dirtyDetail = (item: ManagedWorktree): string => {
    const parts: string[] = [];
    if (item.changedFiles > 0) {
      parts.push(t("worktrees.changedFiles", { count: item.changedFiles }));
    }
    if (item.commitsAhead > 0) {
      parts.push(t("worktrees.commitsAhead", { count: item.commitsAhead }));
    }
    return parts.join(" · ");
  };

  const hookLabels: Record<ProjectHookKind, string> = {
    setup: t("worktrees.hookSetup"),
    copy: t("worktrees.hookCopy"),
    teardown: t("worktrees.hookTeardown"),
  };

  return (
    <div className={styles.page}>
      {error !== null && <Alert tone="danger" title={error} />}

      {/* 顶部总览：一眼看清总数、使用中、可安全清理和磁盘占用，可点击直接筛选 */}
      <div className={styles.statsGrid} data-worktrees-summary="">
        <button
          type="button"
          className={styles.statCard}
          aria-pressed={statusFilter === "all"}
          onClick={() => setStatusFilter("all")}
        >
          <span className={styles.statLabel}>{t("worktrees.summaryTotal")}</span>
          <span className={styles.statValue}>{loaded ? items.length : "—"}</span>
        </button>

        <button
          type="button"
          className={styles.statCard}
          aria-pressed={statusFilter === "inUse"}
          data-tone={inUseCount > 0 ? "ok" : undefined}
          onClick={() => setStatusFilter((prev) => (prev === "inUse" ? "all" : "inUse"))}
        >
          <span className={styles.statLabel}>{t("worktrees.summaryInUse")}</span>
          <span className={styles.statValue}>{loaded ? inUseCount : "—"}</span>
        </button>

        <button
          type="button"
          className={styles.statCard}
          aria-pressed={statusFilter === "cleanable"}
          data-tone={cleanableCount > 0 ? "accent" : undefined}
          onClick={() => setStatusFilter((prev) => (prev === "cleanable" ? "all" : "cleanable"))}
        >
          <span className={styles.statLabel}>{t("worktrees.summaryCleanable")}</span>
          <span className={styles.statValue}>{loaded ? cleanableCount : "—"}</span>
        </button>

        <div className={styles.statCard} data-static="">
          <span className={styles.statLabel}>
            <HardDrive size={12} strokeWidth={1.85} aria-hidden />
            <span>{t("worktrees.summaryDisk")}</span>
          </span>
          <span className={styles.statValue} data-muted={!diskSummary.complete && items.length > 0}>
            {diskText}
          </span>
        </div>
      </div>

      {/* 区块一：Worktree 存储与清理 */}
      <section className={styles.section} data-worktrees-storage="">
        <div className={styles.sectionHead}>
          <div className={styles.sectionTitleGroup}>
            <h3 className={styles.sectionTitle}>{t("worktrees.kept")}</h3>
            {loaded && <span className={styles.countBadge}>{items.length}</span>}
            {diskSummary.complete && diskSummary.total > 0 && (
              <span className={styles.sizeBadge}>{formatBytes(diskSummary.total)}</span>
            )}
          </div>
          <Button
            size="xs"
            variant="ghost"
            icon
            disabled={refreshing || !connected}
            aria-label={t("worktrees.refresh")}
            title={t("worktrees.refresh")}
            onClick={refresh}
          >
            <RefreshCw
              size={13}
              strokeWidth={1.8}
              className={refreshing ? styles.spinning : undefined}
              aria-hidden
            />
          </Button>
        </div>

        <div className={styles.card}>
          <SettingsRow
            title={t("worktrees.autoCleanup")}
            description={t("worktrees.autoCleanupHint")}
            control={
              <>
                <Button
                  size="sm"
                  disabled={cleaning || cleanableCount === 0}
                  title={cleanableCount === 0 ? t("worktrees.nothingToClean") : undefined}
                  onClick={() => setConfirmCleanup(true)}
                >
                  <Sparkles size={13} strokeWidth={1.8} aria-hidden />
                  <span>
                    {cleaning
                      ? t("worktrees.cleaning")
                      : cleanableCount > 0
                        ? t("worktrees.cleanNowCount", { count: cleanableCount })
                        : t("worktrees.cleanNow")}
                  </span>
                </Button>
                {cleanupDays !== null && (
                  <Select
                    label={t("worktrees.autoCleanup")}
                    value={String(cleanupDays)}
                    options={dayChoices.map((value) => ({
                      value: String(value),
                      label: daysLabel(value),
                    }))}
                    onChange={(value) => void saveDays(Number(value))}
                  />
                )}
              </>
            }
          />

          {notice !== null && (
            <div className={styles.noticeBar} role="status">
              <span className={styles.noticeLead}>
                <CheckCircle2 size={14} strokeWidth={1.85} aria-hidden />
                <span>{notice}</span>
              </span>
              <Button
                size="xs"
                variant="ghost"
                icon
                aria-label={t("common.close")}
                onClick={() => setNotice(null)}
              >
                <X size={12} strokeWidth={2} aria-hidden />
              </Button>
            </div>
          )}

          {items.length > 0 && (
            <div className={styles.filterBar}>
              <div
                className={styles.filterPills}
                role="group"
                aria-label={t("worktrees.filterLabel")}
              >
                {(
                  [
                    { id: "all", label: t("worktrees.filterAll"), count: items.length },
                    { id: "inUse", label: t("worktrees.filterInUse"), count: inUseCount },
                    {
                      id: "cleanable",
                      label: t("worktrees.filterCleanable"),
                      count: cleanableCount,
                    },
                    { id: "modified", label: t("worktrees.filterModified"), count: modifiedCount },
                  ] as const
                ).map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    className={styles.filterPill}
                    aria-pressed={statusFilter === option.id}
                    onClick={() => setStatusFilter(option.id)}
                  >
                    <span>{option.label}</span>
                    <span className={styles.filterNum}>{option.count}</span>
                  </button>
                ))}
              </div>

              <div className={styles.filterControls}>
                {worktreeProjects.length >= 2 && (
                  <Select
                    label={t("worktrees.filterProjectLabel")}
                    value={effectiveProjectFilter}
                    options={[
                      { value: "all", label: t("worktrees.allProjects") },
                      ...worktreeProjects.map((project) => ({
                        value: project.id,
                        label: project.name,
                      })),
                    ]}
                    onChange={setProjectFilter}
                  />
                )}
                {showWorktreeSearch && (
                  <label className={styles.searchBox}>
                    <Search size={13} strokeWidth={1.8} className={styles.searchIcon} aria-hidden />
                    <input
                      type="text"
                      className={styles.searchInput}
                      value={wtQuery}
                      placeholder={t("worktrees.searchWorktrees")}
                      aria-label={t("worktrees.searchWorktrees")}
                      spellCheck={false}
                      onChange={(event) => setWtQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && wtQuery !== "") {
                          event.stopPropagation();
                          setWtQuery("");
                        }
                      }}
                    />
                    {wtQuery !== "" && (
                      <Button
                        size="xs"
                        variant="ghost"
                        icon
                        aria-label={t("worktrees.clearSearch")}
                        onClick={() => setWtQuery("")}
                      >
                        <X size={12} strokeWidth={2} aria-hidden />
                      </Button>
                    )}
                  </label>
                )}
              </div>
            </div>
          )}

          {!loaded && error === null ? (
            <div className={styles.emptyInline}>{t("common.loading")}</div>
          ) : items.length === 0 ? (
            <div className={styles.emptyInline} data-worktrees-empty="">
              <FolderGit2 size={18} strokeWidth={1.65} className={styles.emptyIcon} aria-hidden />
              <div className={styles.emptyTitle}>{t("worktrees.noneKept")}</div>
              <p className={styles.emptyHint}>{t("worktrees.noneKeptHint")}</p>
            </div>
          ) : visibleWorktrees.length === 0 ? (
            <div className={styles.emptyInline}>
              <div className={styles.emptyTitle}>{t("worktrees.noMatchingWorktrees")}</div>
              {hasWorktreeFilters && (
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setStatusFilter("all");
                    setProjectFilter("all");
                    setWtQuery("");
                  }}
                >
                  {t("worktrees.clearSearch")}
                </Button>
              )}
            </div>
          ) : (
            <div className={styles.wtList}>
              {visibleWorktrees.map((item) => (
                <WorktreeRow
                  key={item.path}
                  item={item}
                  project={projectMap.get(item.projectId)}
                  size={sizes.get(item.path)}
                  loadingSizes={loadingSizes}
                  canWrite={canWrite}
                  confirming={confirmingPath === item.path}
                  removing={removingPath === item.path}
                  usedByThreads={threadsByWorktreePath.get(item.path) ?? []}
                  onOpenThread={openThread}
                  onStartThread={startThread}
                  onRequestConfirm={() => setConfirmingPath(item.path)}
                  onClearConfirm={() =>
                    setConfirmingPath((current) => (current === item.path ? null : current))
                  }
                  onDeleteDirect={() => void remove(item)}
                  onRequestDirtyDelete={() => setDirtyDeleteTarget(item)}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* 区块二：按项目的 Worktree 设置 */}
      <section className={styles.section} data-worktrees-projects="">
        <div className={styles.sectionHead}>
          <div className={styles.sectionTitleGroup}>
            <h3 className={styles.sectionTitle}>{t("worktrees.projects")}</h3>
            <span className={styles.countBadge}>{gitProjects.length}</span>
          </div>
          {showProjectSearch && (
            <label className={styles.searchBox}>
              <Search size={13} strokeWidth={1.8} className={styles.searchIcon} aria-hidden />
              <input
                type="text"
                className={styles.searchInput}
                value={projectQuery}
                placeholder={t("worktrees.searchProjects")}
                aria-label={t("worktrees.searchProjects")}
                spellCheck={false}
                onChange={(event) => setProjectQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && projectQuery !== "") {
                    event.stopPropagation();
                    setProjectQuery("");
                  }
                }}
              />
              {projectQuery !== "" && (
                <Button
                  size="xs"
                  variant="ghost"
                  icon
                  aria-label={t("worktrees.clearSearch")}
                  onClick={() => setProjectQuery("")}
                >
                  <X size={12} strokeWidth={2} aria-hidden />
                </Button>
              )}
            </label>
          )}
        </div>

        {gitProjects.length === 0 ? (
          <div className={styles.emptyCard} data-worktrees-no-git="">
            <FolderGit2 size={20} strokeWidth={1.65} className={styles.emptyIcon} aria-hidden />
            <div className={styles.emptyTitle}>{t("worktrees.noGitProjects")}</div>
            <p className={styles.emptyHint}>{t("worktrees.noGitProjectsHint")}</p>
            <Button size="sm" onClick={() => openSettings("projects")}>
              {t("worktrees.goToProjects")}
            </Button>
          </div>
        ) : visibleGitProjects.length === 0 ? (
          <div className={styles.emptyCard}>
            <div className={styles.emptyTitle}>{t("worktrees.noMatchingProjects")}</div>
            <Button size="xs" variant="ghost" onClick={() => setProjectQuery("")}>
              {t("worktrees.clearSearch")}
            </Button>
          </div>
        ) : (
          <div className={styles.card}>
            {visibleGitProjects.map((project) => {
              const isOpen = expandedIds.has(project.id);
              const hooks = configuredProjectHooks(project);
              const isWorktreeDefault = project.defaultThreadMode === "worktree";

              return (
                <div
                  key={project.id}
                  ref={(node) => {
                    if (node === null) projectRefs.current.delete(project.id);
                    else projectRefs.current.set(project.id, node);
                  }}
                  className={styles.project}
                  data-open={isOpen ? "true" : undefined}
                  data-worktree-project={project.id}
                >
                  <button
                    type="button"
                    className={styles.projectSummary}
                    aria-expanded={isOpen}
                    onClick={() => toggleProject(project.id)}
                  >
                    <ChevronRight size={14} className={styles.chevron} aria-hidden />
                    <ProjectIcon project={project} size={22} />
                    <div className={styles.identity}>
                      <div className={styles.name}>{project.name}</div>
                      <div className={styles.path} title={project.rootPath}>
                        {project.rootPath}
                      </div>
                    </div>
                    <div className={styles.projectBadges}>
                      {hooks.map((hook) => (
                        <span key={hook} className={styles.hookBadge}>
                          {hookLabels[hook]}
                        </span>
                      ))}
                      <span
                        className={styles.modeBadge}
                        data-worktree={isWorktreeDefault ? "true" : undefined}
                      >
                        {isWorktreeDefault ? t("worktrees.modeWorktree") : t("worktrees.modeLocal")}
                      </span>
                    </div>
                  </button>

                  {isOpen && (
                    <div className={styles.body}>
                      <SettingsRow
                        title={t("worktrees.defaultMode")}
                        description={t("worktrees.defaultModeHintKey", { alt: altKey })}
                        control={
                          <SegmentedControl<"local" | "worktree">
                            label={t("worktrees.defaultMode")}
                            value={project.defaultThreadMode ?? "local"}
                            options={[
                              { value: "local", label: t("worktrees.modeLocal") },
                              { value: "worktree", label: t("worktrees.modeWorktree") },
                            ]}
                            onChange={(value) => void setMode(project, value)}
                          />
                        }
                      />
                      <SettingsRow
                        title={t("worktrees.setupCommand")}
                        description={t("worktrees.setupCommandHint")}
                      >
                        <ProjectSettingField
                          project={project}
                          field="worktreeSetup"
                          placeholder={t("worktrees.setupCommandPlaceholder")}
                        />
                      </SettingsRow>
                      <SettingsRow
                        title={t("worktrees.copyFiles")}
                        description={t("worktrees.copyFilesHint")}
                      >
                        <ProjectSettingField
                          project={project}
                          field="worktreeCopy"
                          placeholder={t("worktrees.copyFilesPlaceholder")}
                          multiline
                        />
                      </SettingsRow>
                      <SettingsRow
                        title={t("worktrees.teardownCommand")}
                        description={t("worktrees.teardownCommandHint")}
                      >
                        <ProjectSettingField
                          project={project}
                          field="worktreeTeardown"
                          placeholder={t("worktrees.teardownCommandPlaceholder")}
                        />
                      </SettingsRow>
                      <div className={styles.envPanel}>
                        <div className={styles.envTitle}>{t("worktrees.envTitle")}</div>
                        <div className={styles.envGrid}>
                          {ENV_VARS.map((entry) => (
                            <EnvVarChip
                              key={entry.name}
                              name={entry.name}
                              description={t(entry.labelKey)}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* 一键清理确认对话框 */}
      <Dialog
        nested
        open={confirmCleanup}
        onOpenChange={setConfirmCleanup}
        title={t("worktrees.cleanNow")}
        description={t("worktrees.confirmCleanup")}
      >
        <div className="delete-actions">
          <Button variant="danger" onClick={() => void cleanNow()}>
            {t("worktrees.cleanNow")}
          </Button>
          <Button variant="ghost" onClick={() => setConfirmCleanup(false)}>
            {t("common.cancel")}
          </Button>
        </div>
      </Dialog>

      {/* 有未保存改动/独有提交的 worktree 删除确认对话框 */}
      <Dialog
        nested
        open={dirtyDeleteTarget !== null}
        onOpenChange={(open) => {
          if (!open) setDirtyDeleteTarget(null);
        }}
        title={
          dirtyDeleteTarget === null
            ? ""
            : t("worktrees.removeDialogTitle", { branch: dirtyDeleteTarget.branch })
        }
        {...(dirtyDeleteTarget === null
          ? {}
          : {
              description: t("worktrees.removeDialogDirty", {
                detail: dirtyDetail(dirtyDeleteTarget),
              }),
            })}
      >
        <div className="delete-actions">
          <Button
            variant="danger"
            onClick={() => {
              if (dirtyDeleteTarget !== null) void remove(dirtyDeleteTarget);
            }}
          >
            {t("worktrees.deleteAction")}
          </Button>
          <Button variant="ghost" onClick={() => setDirtyDeleteTarget(null)}>
            {t("common.cancel")}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
