import { isScratchProject, SCRATCH_PROJECT_ID, type Project } from "@zulv/contracts";
import FolderPlus from "kubai-icons-react/line/icons/folder-plus";
import { ChevronDown, GitBranch, MessageSquareDashed } from "lucide-react";
import { Fragment, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import styles from "./EmptyState.module.css";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { projectLabel } from "../sidebar/sidebarThreads.ts";
import { PickerList, type PickerItem } from "../ui/PickerList.tsx";
import { Popover } from "../ui/Popover.tsx";

interface NewThreadHeroProps {
  /** "无项目"在第一次用之前可能还不在项目列表里,所以另给 id。 */
  readonly projectId: string;
  readonly project: Project | undefined;
  /** 线程会用独立 worktree;分支名在创建之后才知道。 */
  readonly worktree: { readonly branch: string | null } | undefined;
  /** 点标题里的项目名快速换一个项目(null = "无项目");不给就是纯文字(线程已经建好,项目不能再换)。 */
  readonly switcher?: {
    readonly projects: ReadonlyArray<Project>;
    readonly onChange: (project: Project | null) => void;
    /** 没有 admin 权限时为 undefined,不显示"添加项目"。 */
    readonly onAddProject: (() => void) | undefined;
  };
}

const ICON = { size: 12, strokeWidth: 1.75, "aria-hidden": true } as const;
const TITLE_ICON = { size: 20, strokeWidth: 1.75, "aria-hidden": true } as const;
const ITEM_ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;
/** 插进翻译里占位的标记,渲染时把它换成可点击的项目名。 */
const SLOT = "\u0001";

/** 新线程(还没有任何消息)的欢迎区:应用图标、可换项目的标题、工作区信息。输入框在它下面,由调用方排。 */
export function NewThreadHero({ projectId, project, worktree, switcher }: NewThreadHeroProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const scratch = isScratchProject({ id: projectId });
  const noProject = t("sidebar.noProject");
  const label = scratch ? noProject : project === undefined ? "" : projectLabel(project, noProject);

  const choose = (next: Project | null) => {
    setOpen(false);
    switcher?.onChange(next);
  };
  const onAddProject = switcher?.onAddProject;
  const items: PickerItem[] = [
    ...(onAddProject === undefined
      ? []
      : [
          {
            id: "add-project",
            label: t("sidebar.addProject"),
            icon: <FolderPlus {...ITEM_ICON} trigger="auto" />,
            onSelect: () => {
              setOpen(false);
              onAddProject();
            },
          },
        ]),
    {
      id: SCRATCH_PROJECT_ID,
      label: noProject,
      icon: <MessageSquareDashed {...ITEM_ICON} />,
      selected: scratch,
      onSelect: () => choose(null),
    },
    ...(switcher?.projects ?? [])
      .filter((candidate) => !isScratchProject(candidate))
      .map((candidate) => ({
        id: `project:${candidate.id}`,
        label: projectLabel(candidate, noProject),
        icon: <ProjectIcon project={candidate} />,
        selected: candidate.id === projectId,
        onSelect: () => choose(candidate),
      })),
  ];

  const icon = scratch ? (
    <MessageSquareDashed {...TITLE_ICON} />
  ) : (
    project !== undefined && <ProjectIcon project={project} size={TITLE_ICON.size} />
  );
  const trigger = (
    <button type="button" className={styles.projectName} title={project?.rootPath}>
      {icon}
      <span>{label}</span>
      <ChevronDown className={styles.chevron} size={16} strokeWidth={2} aria-hidden />
    </button>
  );
  const name =
    switcher === undefined ? (
      <span className={styles.projectStatic}>
        {icon}
        <span>{label}</span>
      </span>
    ) : (
      <Popover open={open} onOpenChange={setOpen} align="center" trigger={trigger}>
        <PickerList
          items={items}
          placeholder={t("sidebar.searchProjects")}
          emptyText={t("sidebar.noMatchingProjects")}
        />
      </Popover>
    );
  const parts = label === "" ? null : t("thread.newTitle", { project: SLOT }).split(SLOT);

  return (
    <div className={styles.root}>
      <img className={styles.appIcon} src="/icon-192.png" width={48} height={48} alt="" />
      <h1 className={styles.title}>
        {parts === null ? (
          t("thread.newTitleNoProject")
        ) : (
          <>
            {parts.map((part, index) => (
              <Fragment key={index}>
                {index > 0 && name}
                {part}
              </Fragment>
            ))}
          </>
        )}
      </h1>
      {worktree !== undefined && (
        <div className={styles.chips}>
          <span className={styles.chip} title={t("thread.worktreeHint")}>
            <GitBranch {...ICON} />
            <span>{worktree.branch ?? t("newThreadDialog.modeWorktree")}</span>
          </span>
        </div>
      )}
    </div>
  );
}
