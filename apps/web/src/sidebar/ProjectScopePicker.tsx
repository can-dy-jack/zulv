import { isScratchProject, type Project } from "@zulv/contracts";
import Folder from "kubai-icons-react/line/icons/folder";
import FolderPlus from "kubai-icons-react/line/icons/folder-plus";
import Layers from "kubai-icons-react/line/icons/layers";
import { useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { projectLabel } from "./sidebarThreads.ts";
import styles from "./Sidebar.module.css";
import { PickerList, type PickerItem } from "../ui/PickerList.tsx";
import { Button } from "../ui/Button.tsx";
import { Popover } from "../ui/Popover.tsx";

interface ProjectScopePickerProps {
  readonly projects: ReadonlyArray<Project>;
  /** 当前筛选的项目;null = 全部项目。 */
  readonly scope: Project | null;
  readonly onScopeChange: (projectId: string | null) => void;
  /** 没有 admin 权限时为 undefined,不显示"添加项目"。 */
  readonly onAddProject: (() => void) | undefined;
}

const ICON = { size: 14, strokeWidth: 1.75, trigger: "auto" } as const;

/** 侧栏顶部的项目筛选:选一个项目后侧栏只显示它的线程。 */
export function ProjectScopePicker({
  projects,
  scope,
  onScopeChange,
  onAddProject,
}: ProjectScopePickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const noProject = t("sidebar.noProject");
  const choose = (projectId: string | null) => {
    setOpen(false);
    onScopeChange(projectId);
  };
  // "无项目"排在真实项目之后(只有建过无项目线程,它才存在)
  const ordered = [
    ...projects.filter((project) => !isScratchProject(project)),
    ...projects.filter(isScratchProject),
  ];
  const items: PickerItem[] = [
    ...(onAddProject === undefined
      ? []
      : [
          {
            id: "add-project",
            label: t("sidebar.addProject"),
            icon: <FolderPlus {...ICON} />,
            onSelect: () => {
              setOpen(false);
              onAddProject();
            },
          },
        ]),
    {
      id: "all-projects",
      label: t("sidebar.allProjects"),
      icon: <Layers {...ICON} />,
      selected: scope === null,
      onSelect: () => choose(null),
    },
    ...ordered.map((project) => ({
      id: `project:${project.id}`,
      label: projectLabel(project, noProject),
      icon: <ProjectIcon project={project} />,
      selected: scope?.id === project.id,
      onSelect: () => choose(project.id),
    })),
  ];
  const label =
    scope === null
      ? t("sidebar.projectScope")
      : t("sidebar.projectScopeActive", { project: projectLabel(scope, noProject) });

  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <Button variant="ghost" icon aria-pressed={scope !== null} aria-label={label} title={label}>
          <span className={styles.filterIcon} data-active={scope !== null || undefined}>
            {scope === null ? (
              <Folder size={16} strokeWidth={1.75} trigger="auto" />
            ) : (
              <ProjectIcon project={scope} size={16} />
            )}
          </span>
        </Button>
      }
    >
      <PickerList
        items={items}
        placeholder={t("sidebar.searchProjects")}
        emptyText={t("sidebar.noMatchingProjects")}
      />
    </Popover>
  );
}
