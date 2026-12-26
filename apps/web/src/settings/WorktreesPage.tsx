import { isScratchProject, type ManagedWorktree, type Project } from "@zulv/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useConnectionStatus, useScopes, useServerInfo, useStore } from "../state/hooks.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { formatBytes } from "./InstallProgress.tsx";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection, shell } from "../state/runtime.ts";
import { Alert } from "../ui/Alert.tsx";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./WorktreesPage.module.css";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Select } from "../ui/Select.tsx";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { rememberNewThreadProject } from "../new-thread/defaultTarget.ts";
import { closeSettings } from "./openSettings.ts";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

type SettingField = "worktreeSetup" | "worktreeCopy" | "worktreeTeardown";

/** 项目的 worktree 文本设置(创建后命令、要复制的文件、删除前命令):失焦保存(空串 = 清除);单行的回车也保存。 */
function SettingInput({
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
  const [error, setError] = useState<string | null>(null);
  const current = project[field] ?? "";
  const save = async (value: string) => {
    if (value === current) return;
    setError(null);
    try {
      await shell.updateProject({ projectId: project.id, [field]: value });
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  return (
    <>
      {multiline ? (
        <textarea
          key={current}
          defaultValue={current}
          rows={3}
          placeholder={placeholder}
          onBlur={(e) => void save(e.target.value.trim())}
        />
      ) : (
        <input
          key={current}
          defaultValue={current}
          placeholder={placeholder}
          onBlur={(e) => void save(e.target.value.trim())}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      )}
      {error !== null && <div className="form-error">{error}</div>}
    </>
  );
}

const CLEANUP_DAYS = [0, 1, 3, 7, 14, 30, 90];

/** 保留的 worktree(线程删掉后留下的):自动清理的开关、立即清理、逐个查看磁盘占用和删除(两步确认,改动会丢)。 */
function KeptWorktrees() {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const [items, setItems] = useState<ReadonlyArray<ManagedWorktree>>([]);
  const [sizes, setSizes] = useState<ReadonlyMap<string, number | null>>(new Map());
  const [cleanupDays, setCleanupDays] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [confirmCleanup, setConfirmCleanup] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const navigate = useNavigate();
  const canWrite = useScopes().has("write");

  const startThread = (item: ManagedWorktree) => {
    closeSettings();
    rememberNewThreadProject(item.projectId);
    void navigate({
      to: "/new",
      search: { project: item.projectId, worktree: true, reuse: item.path },
    });
  };

  const connected = useConnectionStatus() === "open";

  const refresh = useCallback(() => {
    if (!connected) return;
    setError(null);
    connection.request("listWorktrees").then(
      (next) => {
        setItems(next);
        setLoaded(true);
      },
      (reason: unknown) => setError(errorText(reason)),
    );
    // 算大小要遍历目录,慢:列表先出来,大小随后补上
    connection.request("getWorktreeUsage").then(
      (usage) => setSizes(new Map(usage.map((entry) => [entry.path, entry.bytes]))),
      () => {},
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
    setConfirming(null);
    try {
      await connection.request("removeWorktree", { path: item.path });
      refresh();
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const known = items
    .map((item) => sizes.get(item.path))
    .filter((bytes): bytes is number => bytes != null);
  const total = known.reduce((sum, bytes) => sum + bytes, 0);
  const daysLabel = (value: number) =>
    value === 0 ? t("threadSettings.off") : t("threadSettings.days", { count: value });
  const choices =
    cleanupDays === null || CLEANUP_DAYS.includes(cleanupDays)
      ? CLEANUP_DAYS
      : [...CLEANUP_DAYS, cleanupDays];

  return (
    <>
      <Dialog
        nested
        open={confirmCleanup}
        onOpenChange={setConfirmCleanup}
        title={t("worktrees.cleanNow")}
        description={t("worktrees.confirmCleanup")}
      >
        <div className="delete-actions">
          <Button onClick={() => setConfirmCleanup(false)}>{t("common.cancel")}</Button>
          <Button variant="danger" onClick={() => void cleanNow()}>
            {t("worktrees.cleanNow")}
          </Button>
        </div>
      </Dialog>
      <SettingsSection
        title={
          known.length === 0 || known.length !== items.length
            ? t("worktrees.kept")
            : `${t("worktrees.kept")} · ${formatBytes(total)}`
        }
      >
        <SettingsRow
          title={t("worktrees.autoCleanup")}
          description={notice ?? t("worktrees.autoCleanupHint")}
          control={
            <>
              <Button
                size="sm"
                disabled={cleaning || !items.some((item) => !item.inUse)}
                onClick={() => setConfirmCleanup(true)}
              >
                {cleaning ? t("worktrees.cleaning") : t("worktrees.cleanNow")}
              </Button>
              {cleanupDays !== null && (
                <Select
                  label={t("worktrees.autoCleanup")}
                  value={String(cleanupDays)}
                  options={choices.map((value) => ({
                    value: String(value),
                    label: daysLabel(value),
                  }))}
                  onChange={(value) => void saveDays(Number(value))}
                />
              )}
            </>
          }
        />
        {items.map((item) => {
          const size = sizes.get(item.path);
          return (
            <SettingsRow
              key={item.path}
              title={item.branch}
              description={[
                item.projectName,
                item.changedFiles === 0 && item.commitsAhead === 0
                  ? t("worktrees.clean")
                  : t("worktrees.stats", { files: item.changedFiles, commits: item.commitsAhead }),
                t("worktrees.lastUsed", { time: formatDateTime(item.lastActivityAt) }),
                ...(size === undefined || size === null ? [] : [formatBytes(size)]),
              ].join(" · ")}
              control={
                <>
                  {canWrite && (
                    <Button size="sm" variant="ghost" onClick={() => startThread(item)}>
                      {t("worktrees.newThread")}
                    </Button>
                  )}
                  {item.inUse ? (
                    <span>{t("worktrees.inUse")}</span>
                  ) : (
                    <Button
                      size="sm"
                      variant={confirming === item.path ? "danger" : "ghost"}
                      onClick={() =>
                        confirming === item.path ? void remove(item) : setConfirming(item.path)
                      }
                    >
                      {confirming === item.path ? t("worktrees.confirmRemove") : t("common.delete")}
                    </Button>
                  )}
                </>
              }
            />
          );
        })}
        {items.length === 0 && !error && (
          <SettingsRow title={t(loaded ? "worktrees.noneKept" : "common.loading")} />
        )}
      </SettingsSection>
      {error !== null && <Alert tone="danger" title={error} />}
    </>
  );
}

/** Worktree(只有 admin 看得到):每个 Git 项目的默认工作区模式和创建后命令。 */
export function WorktreesPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const { shell: snapshot } = useStore(shell.store);
  const [error, setError] = useState<string | null>(null);
  const connected = useConnectionStatus() === "open";
  // 断线时的报错,重连后就过时了
  useEffect(() => {
    if (connected) setError(null);
  }, [connected]);
  if (info === null || !info.scopes.includes("admin")) return null;

  const projects = snapshot.projects.filter((p) => p.isGit && !isScratchProject(p));

  const setMode = async (project: Project, value: string) => {
    setError(null);
    try {
      await shell.updateProject({
        projectId: project.id,
        defaultThreadMode: value === "worktree" ? "worktree" : "local",
      });
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  return (
    <>
      {error !== null && <Alert tone="danger" title={error} />}
      {projects.length > 0 && (
        <SettingsSection title={t("worktrees.projects")}>
          {projects.map((project) => (
            <details
              className={styles.project}
              key={project.id}
              // 只有一个项目时直接展开;之后开合由用户决定
              open={projects.length === 1 ? true : undefined}
            >
              <summary>
                <ChevronRight size={14} className={styles.chevron} aria-hidden />
                <ProjectIcon project={project} size={20} />
                <div className={styles.identity}>
                  <div className={styles.name}>{project.name}</div>
                  <div className={styles.path} title={project.rootPath}>
                    {project.rootPath}
                  </div>
                </div>
                <span className={styles.mode}>
                  {project.defaultThreadMode === "worktree"
                    ? t("worktrees.modeWorktree")
                    : t("worktrees.modeLocal")}
                </span>
              </summary>
              <div className={styles.body}>
                <SettingsRow
                  title={t("worktrees.defaultMode")}
                  description={t("worktrees.defaultModeHint")}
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
                  <SettingInput
                    project={project}
                    field="worktreeSetup"
                    placeholder={t("worktrees.setupCommandPlaceholder")}
                  />
                </SettingsRow>
                <SettingsRow
                  title={t("worktrees.copyFiles")}
                  description={t("worktrees.copyFilesHint")}
                >
                  <SettingInput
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
                  <SettingInput
                    project={project}
                    field="worktreeTeardown"
                    placeholder={t("worktrees.teardownCommandPlaceholder")}
                  />
                </SettingsRow>
                <div className={styles.env}>{t("worktrees.envHint")}</div>
              </div>
            </details>
          ))}
        </SettingsSection>
      )}
      {projects.length === 0 && (
        <SettingsSection title={t("worktrees.projects")}>
          <SettingsRow title={t("worktrees.noGitProjects")} />
        </SettingsSection>
      )}
      <KeptWorktrees />
    </>
  );
}
