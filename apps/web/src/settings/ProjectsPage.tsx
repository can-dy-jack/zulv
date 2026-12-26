import { isActiveRunStatus, isScratchProject, type Project } from "@zulv/contracts";
import { useState } from "react";
import { useServerInfo, useStore } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { shell } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SettingsRow, SettingsSection } from "./primitives.tsx";
import styles from "./ProjectsPage.module.css";

/** 图标路径输入框:失焦或回车时保存(空串 = 清除,回到自动查找)。 */
function IconPathInput({ project }: { readonly project: Project }) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const save = async (value: string) => {
    if (value === (project.iconPath ?? "")) return;
    setError(null);
    try {
      await shell.updateProject({ projectId: project.id, iconPath: value });
    } catch (reason) {
      setError(errorText(reason));
    }
  };
  return (
    <>
      <input
        className={styles.iconPath}
        aria-label={t("projectSettings.icon")}
        key={project.iconPath ?? ""}
        defaultValue={project.iconPath ?? ""}
        placeholder={t("projectSettings.iconPlaceholder")}
        spellCheck={false}
        onBlur={(e) => void save(e.target.value.trim())}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
      />
      {error !== null && <div className="form-error">{error}</div>}
    </>
  );
}

/**
 * 移除项目:只从 zulv 里移除,项目目录不动;它的对话一起删掉。Git 项目让用户选 worktree
 * (包括此前删对话时保留的)一并删除还是留在磁盘上——项目移除后 设置 → Worktree 就管不到它们了。
 */
function ProjectHeader({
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
  return (
    <div className={styles.header}>
      <ProjectIcon project={project} size={28} />
      <div className={styles.identity}>
        <div className={styles.name}>{project.name}</div>
        <div className={styles.path} title={project.rootPath}>
          {project.rootPath}
        </div>
        {busy && <div className={styles.note}>{t("projectSettings.removeBusy")}</div>}
        {error !== null && <div className="form-error">{error}</div>}
      </div>
      <Button
        variant="danger"
        size="sm"
        disabled={busy || pending}
        onClick={() => setConfirming(true)}
      >
        {t("projectSettings.removeAction")}
      </Button>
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
          <Button onClick={() => setConfirming(false)}>{t("common.cancel")}</Button>
        </div>
      </Dialog>
    </div>
  );
}

/** 项目(只有 admin 看得到):每个项目的图标,以及移除项目。 */
export function ProjectsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const { shell: snapshot } = useStore(shell.store);
  if (info === null || !info.scopes.includes("admin")) return null;

  const projects = snapshot.projects.filter((p) => !isScratchProject(p));
  return (
    <>
      {projects.map((project) => (
        <SettingsSection key={project.id}>
          <ProjectHeader
            project={project}
            threadCount={
              snapshot.threads.filter((entry) => entry.thread.projectId === project.id).length
            }
            busy={snapshot.threads.some(
              (entry) =>
                entry.thread.projectId === project.id &&
                entry.latestRun !== null &&
                isActiveRunStatus(entry.latestRun.status),
            )}
          />
          <SettingsRow
            title={t("projectSettings.icon")}
            description={t("projectSettings.iconHint")}
            control={<IconPathInput project={project} />}
          />
        </SettingsSection>
      ))}
      {projects.length === 0 && (
        <SettingsSection title={t("settings.pages.projects")}>
          <SettingsRow title={t("projectSettings.noProjects")} />
        </SettingsSection>
      )}
    </>
  );
}
