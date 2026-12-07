import { isScratchProject, type Project } from "@zulv/contracts";
import { useState } from "react";
import { useServerInfo, useStore } from "../state/hooks.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { shell } from "../state/runtime.ts";
import { SettingsRow, SettingsSection } from "./primitives.tsx";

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

/** 项目(只有 admin 看得到):每个项目的图标。 */
export function ProjectsPage() {
  const { t } = useTranslation();
  const info = useServerInfo();
  const { shell: snapshot } = useStore(shell.store);
  if (info === null || !info.scopes.includes("admin")) return null;

  const projects = snapshot.projects.filter((p) => !isScratchProject(p));
  return (
    <>
      {projects.map((project) => (
        <SettingsSection key={project.id} title={`${project.name} · ${project.rootPath}`}>
          <SettingsRow
            title={t("projectSettings.icon")}
            description={t("projectSettings.iconHint")}
            control={<ProjectIcon project={project} size={20} />}
          >
            <IconPathInput project={project} />
          </SettingsRow>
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
