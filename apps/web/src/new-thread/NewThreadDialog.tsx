import { isScratchProject, SCRATCH_PROJECT_ID, type Project } from "@zulv/contracts";
import FolderPlus from "kubai-icons-react/line/icons/folder-plus";
import { MessageSquareDashed } from "lucide-react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { useTranslation } from "../i18n/index.ts";
import { CommandPalette, type PaletteItem } from "../ui/CommandPalette.tsx";

interface NewThreadDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: ReadonlyArray<Project>;
  /** 项目里排第一个、默认高亮的那个:侧栏筛选的项目,或者当前线程所在的项目。 */
  readonly preferredProjectId: string | null;
  /** `projectId` 可以是 SCRATCH_PROJECT_ID("无项目")。 */
  readonly onCreate: (projectId: string, worktree: boolean) => void;
  /** 没有 admin 权限时为 undefined,不显示"添加项目"。 */
  readonly onAddProject: (() => void) | undefined;
}

const ICON = { size: 15, strokeWidth: 1.75, "aria-hidden": true } as const;

/** 新建线程:选一个项目(或"无项目")。↵ 用项目的默认工作区模式,⌘↵ / ⌘+点击 用另一种(仅 Git 项目)。 */
export function NewThreadDialog({
  open,
  onOpenChange,
  projects,
  preferredProjectId,
  onCreate,
  onAddProject,
}: NewThreadDialogProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const group = t("newThreadDialog.group");
  const create = (projectId: string, worktree: boolean) => {
    onOpenChange(false);
    onCreate(projectId, worktree);
  };

  const real = projects.filter((project) => !isScratchProject(project));
  const preferred = real.find((project) => project.id === preferredProjectId) ?? real[0];
  const ordered =
    preferred === undefined ? [] : [preferred, ...real.filter((p) => p !== preferred)];
  const projectItem = (project: Project): PaletteItem => {
    const worktree = project.isGit && project.defaultThreadMode === "worktree";
    return {
      id: `project:${project.id}`,
      title: project.name,
      group,
      keywords: [project.rootPath],
      icon: <ProjectIcon project={project} size={ICON.size} />,
      ...(project.isGit
        ? {
            detail: t(worktree ? "newThreadDialog.modeWorktree" : "newThreadDialog.modeLocal"),
          }
        : {}),
      onSelect: () => create(project.id, worktree),
      ...(project.isGit ? { onAltSelect: () => create(project.id, !worktree) } : {}),
    };
  };
  const noProject: PaletteItem = {
    id: "no-project",
    title: t("sidebar.noProject"),
    group,
    keywords: ["scratch", "none"],
    icon: <MessageSquareDashed {...ICON} />,
    onSelect: () => create(SCRATCH_PROJECT_ID, false),
  };
  const addProject: PaletteItem[] =
    onAddProject === undefined
      ? []
      : [
          {
            id: "add-project",
            title: t("sidebar.addProject"),
            group,
            icon: <FolderPlus {...ICON} trigger="auto" />,
            onSelect: () => {
              onOpenChange(false);
              onAddProject();
            },
          },
        ];
  const items = [...addProject, noProject, ...ordered.map(projectItem)];

  return (
    <CommandPalette
      open={open}
      onOpenChange={onOpenChange}
      items={items}
      // 前两项固定是"添加项目"和"无项目",默认高亮仍是当前项目:↵ 直接在里面新建
      defaultItemId={preferred === undefined ? noProject.id : `project:${preferred.id}`}
      title={t("newThreadDialog.title")}
      placeholder={t("newThreadDialog.placeholder")}
      emptyText={t("newThreadDialog.empty")}
      hints={[
        { keys: "↑↓", label: t("newThreadDialog.hintNavigate") },
        { keys: mac ? "↵" : "Enter", label: t("newThreadDialog.hintCreate") },
        { keys: mac ? "⌘↵" : "Ctrl+Enter", label: t("newThreadDialog.hintWorktree") },
        { keys: "Esc", label: t("newThreadDialog.hintClose") },
      ]}
    />
  );
}
