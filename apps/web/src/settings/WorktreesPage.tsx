import { isScratchProject, type ManagedWorktree, type Project } from "@zulv/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useScopes, useServerInfo, useStore } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection, shell } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Select } from "../ui/Select.tsx";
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

/** 保留的 worktree 列表:线程删掉后留下的;两步确认后删除(改动会丢)。 */
function KeptWorktrees() {
  const { t } = useTranslation();
  const [items, setItems] = useState<ReadonlyArray<ManagedWorktree>>([]);
  const [confirming, setConfirming] = useState<string | null>(null);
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

  const refresh = useCallback(() => {
    connection
      .request("listWorktrees")
      .then(setItems, (reason: unknown) => setError(errorText(reason)));
  }, []);
  useEffect(refresh, [refresh]);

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

  return (
    <SettingsSection title={t("worktrees.kept")}>
      {items.map((item) => (
        <SettingsRow
          key={item.path}
          title={`${item.projectName} · ${item.branch}`}
          description={
            item.changedFiles === 0 && item.commitsAhead === 0
              ? t("worktrees.clean")
              : t("worktrees.stats", { files: item.changedFiles, commits: item.commitsAhead })
          }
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
                  variant={confirming === item.path ? "primary" : "ghost"}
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
      ))}
      {items.length === 0 && <SettingsRow title={t("worktrees.noneKept")} />}
      {error !== null && <div className="form-error">{error}</div>}
    </SettingsSection>
  );
}

/** Worktree(只有 admin 看得到):每个 Git 项目的默认工作区模式和创建后命令。 */
export function WorktreesPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const { shell: snapshot } = useStore(shell.store);
  const [error, setError] = useState<string | null>(null);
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
      {error !== null && <div className="form-error">{error}</div>}
      {projects.map((project) => (
        <SettingsSection key={project.id} title={`${project.name} · ${project.rootPath}`}>
          <SettingsRow
            title={t("worktrees.defaultMode")}
            description={t("worktrees.defaultModeHint")}
            control={
              <Select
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
          <SettingsRow title={t("worktrees.copyFiles")} description={t("worktrees.copyFilesHint")}>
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
        </SettingsSection>
      ))}
      {projects.length === 0 && (
        <SettingsSection title={t("worktrees.projects")}>
          <SettingsRow title={t("worktrees.noGitProjects")} />
        </SettingsSection>
      )}
      <KeptWorktrees />
    </>
  );
}
