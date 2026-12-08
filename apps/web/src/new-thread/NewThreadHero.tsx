import { isScratchProject, type Project } from "@zulv/contracts";
import { Folder, GitBranch, MessageSquare, MessageSquareDashed } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import styles from "./EmptyState.module.css";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { projectLabel } from "../sidebar/sidebarThreads.ts";

interface NewThreadHeroProps {
  /** "无项目"在第一次用之前可能还不在项目列表里,所以另给 id。 */
  readonly projectId: string;
  readonly project: Project | undefined;
  /** 线程会用独立 worktree;分支名在创建之后才知道。 */
  readonly worktree: { readonly branch: string | null } | undefined;
}

const ICON = { size: 12, strokeWidth: 1.75, "aria-hidden": true } as const;

/** 新线程(还没有任何消息)的欢迎区:提示标题和当前项目、工作区信息。输入框在它下面,由调用方排。 */
export function NewThreadHero({ projectId, project, worktree }: NewThreadHeroProps) {
  const { t } = useTranslation();
  const scratch = isScratchProject({ id: projectId });
  const label = project === undefined ? "" : projectLabel(project, t("sidebar.noProject"));
  return (
    <div className={styles.root}>
      <span className={styles.iconBadge} aria-hidden>
        <MessageSquare className={styles.icon} size={20} strokeWidth={1.6} aria-hidden />
      </span>
      <h1 className={styles.title}>
        {scratch || project === undefined
          ? t("thread.newTitleNoProject")
          : t("thread.newTitle", { project: label })}
      </h1>
      {(project !== undefined || scratch) && (
        <div className={styles.chips}>
          <span className={styles.chip} title={project?.rootPath}>
            {project !== undefined ? (
              <ProjectIcon project={project} size={12} />
            ) : scratch ? (
              <MessageSquareDashed {...ICON} />
            ) : (
              <Folder {...ICON} />
            )}
            <span>{scratch ? t("sidebar.noProject") : label}</span>
          </span>
          {worktree !== undefined ? (
            <span className={styles.chip} title={t("thread.worktreeHint")}>
              <GitBranch {...ICON} />
              <span>{worktree.branch ?? t("newThreadDialog.modeWorktree")}</span>
            </span>
          ) : (
            project?.isGit === true && (
              <span className={styles.chip}>
                <span>{t("newThreadDialog.modeLocal")}</span>
              </span>
            )
          )}
        </div>
      )}
    </div>
  );
}
