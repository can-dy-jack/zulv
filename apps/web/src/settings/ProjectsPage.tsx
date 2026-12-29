import { isActiveRunStatus, isScratchProject, type Project } from "@zulv/contracts";
import {
  ArrowUpRight,
  Check,
  Folder,
  FolderGit2,
  FolderPlus,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { AddProjectDialog } from "../sidebar/AddProjectDialog.tsx";
import { useServerInfo, useStore } from "../state/hooks.ts";
import { shell } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { openWorktreeSettings } from "./openSettings.ts";
import { SettingsRow } from "./primitives.tsx";
import styles from "./ProjectsPage.module.css";

export type ProjectTypeFilter = "all" | "git" | "folder";

const SEARCH_THRESHOLD = 4;

/** 按关键词（名称或路径）和仓库类型筛选项目列表。 */
export function filterProjects(
  projects: readonly Project[],
  query: string,
  filter: ProjectTypeFilter,
): Project[] {
  const needle = query.trim().toLowerCase();
  return projects.filter((project) => {
    if (filter === "git" && !project.isGit) return false;
    if (filter === "folder" && project.isGit) return false;
    if (needle === "") return true;
    return (
      project.name.toLowerCase().includes(needle) || project.rootPath.toLowerCase().includes(needle)
    );
  });
}

/** 图标路径输入框：支持回车/点击保存/失焦自动保存、错误原地提示、已保存反馈与一键恢复自动检测。 */
function IconPathInput({ project }: { readonly project: Project }) {
  const { t } = useTranslation();
  const savedValue = project.iconPath ?? "";
  const [draft, setDraft] = useState(savedValue);
  const [saving, setSaving] = useState(false);
  const [savedFeedback, setSavedFeedback] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevSavedRef = useRef(savedValue);
  const savedTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => () => clearTimeout(savedTimerRef.current), []);

  // 服务端值变化且本地未在编辑其它草稿时同步
  useEffect(() => {
    if (prevSavedRef.current !== savedValue) {
      prevSavedRef.current = savedValue;
      setDraft(savedValue);
      setError(null);
    }
  }, [savedValue]);

  const trimmed = draft.trim();
  const dirty = trimmed !== savedValue;

  const flashSaved = () => {
    setSavedFeedback(true);
    clearTimeout(savedTimerRef.current);
    savedTimerRef.current = setTimeout(() => setSavedFeedback(false), 1800);
  };

  const commit = async (nextValue: string) => {
    if (saving || nextValue === savedValue) return;
    setSaving(true);
    setError(null);
    try {
      await shell.updateProject({ projectId: project.id, iconPath: nextValue });
      setDraft(nextValue);
      flashSaved();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={styles.iconField}>
      <form
        className={styles.iconForm}
        onSubmit={(event) => {
          event.preventDefault();
          void commit(trimmed);
        }}
      >
        <input
          className={styles.iconPath}
          aria-label={t("projectSettings.icon")}
          value={draft}
          disabled={saving}
          placeholder={t("projectSettings.iconPlaceholder")}
          spellCheck={false}
          onChange={(event) => {
            setDraft(event.target.value);
            setSavedFeedback(false);
            if (error !== null) setError(null);
          }}
          onBlur={() => {
            if (dirty) void commit(trimmed);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setDraft(savedValue);
              setError(null);
              event.currentTarget.blur();
            }
          }}
        />
        {dirty ? (
          <>
            <Button
              type="submit"
              size="xs"
              variant="primary"
              disabled={saving}
              onMouseDown={(event) => event.preventDefault()}
            >
              {t("projectSettings.save")}
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={saving}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setDraft(savedValue);
                setError(null);
              }}
            >
              {t("common.cancel")}
            </Button>
          </>
        ) : savedValue !== "" ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={saving}
            title={t("projectSettings.resetIcon")}
            onClick={() => void commit("")}
          >
            <RotateCcw size={12} strokeWidth={1.85} aria-hidden />
            {t("projectSettings.resetIcon")}
          </Button>
        ) : null}
      </form>
      {savedFeedback && !dirty && error === null && (
        <div className={styles.savedHint} role="status">
          <Check size={12} strokeWidth={2.2} aria-hidden />
          <span>{t("projectSettings.saved")}</span>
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

/**
 * 单个项目卡片：头部展示图标、名称、仓库类型/对话数/Worktree 状态、可复制路径与快捷操作，
 * 下方配置项目图标。移除操作采用克制按钮并在确认对话框里提示目录不会删除。
 */
function ProjectCard({
  project,
  threadCount,
  busy,
}: {
  readonly project: Project;
  readonly threadCount: number;
  readonly busy: boolean;
}) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, copy] = useCopied();

  const remove = async (discardWorktrees: boolean) => {
    setConfirming(false);
    setPending(true);
    setError(null);
    try {
      await shell.removeProject(project.id, discardWorktrees);
    } catch (reason) {
      setError(errorText(reason));
      setPending(false);
    }
  };

  const hasCustomIcon = project.iconPath !== undefined && project.iconPath !== "";

  return (
    <article className={styles.card} data-project-card={project.id}>
      <div className={styles.header}>
        <div className={styles.iconTile}>
          <ProjectIcon project={project} size={24} />
        </div>

        <div className={styles.identity}>
          <div className={styles.titleRow}>
            <span className={styles.name}>{project.name}</span>
            <span className={styles.badge} data-kind={project.isGit ? "git" : "folder"}>
              {project.isGit ? (
                <FolderGit2 size={11} strokeWidth={1.85} aria-hidden />
              ) : (
                <Folder size={11} strokeWidth={1.85} aria-hidden />
              )}
              <span>
                {project.isGit ? t("projectSettings.badgeGit") : t("projectSettings.badgeFolder")}
              </span>
            </span>
            <span className={styles.badge}>
              {threadCount === 0
                ? t("projectSettings.threadCountEmpty")
                : t("projectSettings.threadCount", { count: threadCount })}
            </span>
            {project.isGit && project.defaultThreadMode === "worktree" && (
              <span className={styles.badge} data-tone="accent">
                {t("projectSettings.badgeDefaultWorktree")}
              </span>
            )}
            {busy && (
              <span className={styles.badge} data-tone="warn">
                <span className={styles.liveDot} aria-hidden />
                <span>{t("projectSettings.badgeBusy")}</span>
              </span>
            )}
          </div>

          <div className={styles.pathRow}>
            <span className={styles.path} title={project.rootPath}>
              {project.rootPath}
            </span>
            <Button
              size="xs"
              variant="ghost"
              icon
              className={styles.copyBtn}
              aria-label={t("projectSettings.copyPath")}
              title={t("projectSettings.copyPath")}
              onClick={() => copy(project.rootPath)}
            >
              <CopyIcon copied={copied} size={12} />
            </Button>
          </div>
        </div>

        <div className={styles.actions}>
          {project.isGit && (
            <Button
              size="xs"
              variant="ghost"
              title={t("projectSettings.openWorktreesTitle")}
              onClick={() => openWorktreeSettings(project.id)}
            >
              <FolderGit2 size={13} strokeWidth={1.75} aria-hidden />
              <span>{t("projectSettings.openWorktrees")}</span>
              <ArrowUpRight size={12} strokeWidth={1.75} aria-hidden />
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            className={styles.removeBtn}
            disabled={busy || pending}
            title={busy ? t("projectSettings.removeBusy") : undefined}
            onClick={() => setConfirming(true)}
          >
            <Trash2 size={13} strokeWidth={1.75} aria-hidden />
            <span>{t("projectSettings.removeAction")}</span>
          </Button>
        </div>
      </div>

      {busy && <div className={styles.busyNote}>{t("projectSettings.removeBusy")}</div>}
      {error !== null && (
        <div className={styles.cardError} role="alert">
          {error}
        </div>
      )}

      <div className={styles.body}>
        <SettingsRow
          title={t("projectSettings.icon")}
          description={
            <span className={styles.iconDesc}>
              <span
                className={styles.iconModeBadge}
                data-custom={hasCustomIcon ? "true" : undefined}
              >
                {hasCustomIcon ? t("projectSettings.iconCustom") : t("projectSettings.iconAuto")}
              </span>
              <span>{t("projectSettings.iconHint")}</span>
            </span>
          }
          control={<IconPathInput project={project} />}
        />
      </div>

      <Dialog
        nested
        open={confirming}
        onOpenChange={setConfirming}
        title={t("projectSettings.removeTitle", { name: project.name })}
        description={
          threadCount === 0
            ? t("projectSettings.removeBodyEmpty", { path: project.rootPath })
            : t("projectSettings.removeBody", { count: threadCount, path: project.rootPath })
        }
      >
        <div className="delete-actions">
          {project.isGit ? (
            <>
              <Button variant="danger" onClick={() => void remove(true)}>
                {t("projectSettings.removeDiscard")}
              </Button>
              <Button onClick={() => void remove(false)}>{t("projectSettings.removeKeep")}</Button>
            </>
          ) : (
            <Button variant="danger" onClick={() => void remove(false)}>
              {t("projectSettings.removeAction")}
            </Button>
          )}
          <Button variant="ghost" onClick={() => setConfirming(false)}>
            {t("common.cancel")}
          </Button>
        </div>
      </Dialog>
    </article>
  );
}

/** 项目设置（仅 admin 可见）：项目一览、添加项目、图标自定义、快捷跳转 Worktree 设置以及安全移除。 */
export function ProjectsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const { shell: snapshot } = useStore(shell.store);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState<ProjectTypeFilter>("all");
  const [addOpen, setAddOpen] = useState(false);

  const projects = useMemo(
    () => snapshot.projects.filter((project) => !isScratchProject(project)),
    [snapshot.projects],
  );

  const threadStats = useMemo(() => {
    const counts = new Map<string, number>();
    const busyIds = new Set<string>();
    let totalThreads = 0;
    for (const entry of snapshot.threads) {
      const pid = entry.thread.projectId;
      counts.set(pid, (counts.get(pid) ?? 0) + 1);
      totalThreads += 1;
      if (entry.latestRun !== null && isActiveRunStatus(entry.latestRun.status)) {
        busyIds.add(pid);
      }
    }
    return { counts, busyIds, totalThreads };
  }, [snapshot.threads]);

  const gitCount = useMemo(() => projects.filter((project) => project.isGit).length, [projects]);
  const folderCount = projects.length - gitCount;
  const hasMixedTypes = gitCount > 0 && folderCount > 0;
  const effectiveFilter = hasMixedTypes ? typeFilter : "all";
  const visible = useMemo(
    () => filterProjects(projects, query, effectiveFilter),
    [projects, query, effectiveFilter],
  );

  if (info === null || !info.scopes.includes("admin")) return null;

  const showSearch = projects.length >= SEARCH_THRESHOLD || query !== "";

  return (
    <div className={styles.page}>
      {projects.length === 0 ? (
        <div className={styles.emptyCard} data-projects-empty="">
          <div className={styles.emptyIcon}>
            <FolderPlus size={22} strokeWidth={1.65} aria-hidden />
          </div>
          <div className={styles.emptyTitle}>{t("projectSettings.noProjects")}</div>
          <p className={styles.emptyHint}>{t("projectSettings.emptyHint")}</p>
          <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
            <Plus size={14} strokeWidth={1.9} aria-hidden />
            {t("projectSettings.addProject")}
          </Button>
        </div>
      ) : (
        <>
          <div className={styles.toolbarWrap}>
            <div className={styles.summaryRow}>
              <div className={styles.summaryMeta}>
                <span className={styles.summaryCount}>
                  {t("projectSettings.summary", { count: projects.length })}
                </span>
                <span className={styles.metaSep} aria-hidden>
                  ·
                </span>
                <span>{t("projectSettings.summaryGit", { count: gitCount })}</span>
                <span className={styles.metaSep} aria-hidden>
                  ·
                </span>
                <span>
                  {t("projectSettings.summaryThreads", { count: threadStats.totalThreads })}
                </span>
              </div>
              <Button size="sm" onClick={() => setAddOpen(true)}>
                <Plus size={14} strokeWidth={1.9} aria-hidden />
                {t("projectSettings.addProject")}
              </Button>
            </div>

            {(showSearch || hasMixedTypes) && (
              <div className={styles.filterRow}>
                {showSearch && (
                  <label className={styles.searchBox}>
                    <Search size={14} strokeWidth={1.8} className={styles.searchIcon} aria-hidden />
                    <input
                      type="text"
                      className={styles.searchInput}
                      value={query}
                      placeholder={t("projectSettings.searchPlaceholder")}
                      aria-label={t("projectSettings.searchPlaceholder")}
                      spellCheck={false}
                      onChange={(event) => setQuery(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Escape" && query !== "") {
                          event.stopPropagation();
                          setQuery("");
                        }
                      }}
                    />
                    {query !== "" && (
                      <Button
                        size="xs"
                        variant="ghost"
                        icon
                        aria-label={t("projectSettings.clearSearch")}
                        onClick={() => setQuery("")}
                      >
                        <X size={12} strokeWidth={2} aria-hidden />
                      </Button>
                    )}
                  </label>
                )}

                {hasMixedTypes && (
                  <div
                    className={styles.filterPills}
                    role="group"
                    aria-label={t("projectSettings.filterLabel")}
                  >
                    {(
                      [
                        {
                          id: "all",
                          label: t("projectSettings.filterAll"),
                          count: projects.length,
                        },
                        { id: "git", label: t("projectSettings.filterGit"), count: gitCount },
                        {
                          id: "folder",
                          label: t("projectSettings.filterFolder"),
                          count: folderCount,
                        },
                      ] as const
                    ).map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        className={styles.filterPill}
                        aria-pressed={effectiveFilter === option.id}
                        onClick={() => setTypeFilter(option.id)}
                      >
                        <span>{option.label}</span>
                        <span className={styles.filterCount}>{option.count}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {visible.length === 0 ? (
            <div className={styles.emptyCard} data-projects-no-match="">
              <Search size={18} strokeWidth={1.7} className={styles.emptyMutedIcon} aria-hidden />
              <div className={styles.emptyTitle}>{t("projectSettings.noMatches")}</div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setQuery("");
                  setTypeFilter("all");
                }}
              >
                {t("projectSettings.clearSearch")}
              </Button>
            </div>
          ) : (
            <div className={styles.list}>
              {visible.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  threadCount={threadStats.counts.get(project.id) ?? 0}
                  busy={threadStats.busyIds.has(project.id)}
                />
              ))}
            </div>
          )}
        </>
      )}

      <AddProjectDialog
        nested
        open={addOpen}
        onOpenChange={setAddOpen}
        projects={projects}
        onAddProject={async (path) => {
          await shell.addProject(path);
        }}
      />
    </div>
  );
}
