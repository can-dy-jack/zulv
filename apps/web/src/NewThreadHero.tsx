import { isScratchProject, type Project, type Thread } from "@zulv/contracts";
import { Folder, GitBranch, MessageSquare, MessageSquareDashed } from "lucide-react";
import { useTranslation } from "./i18n/index.ts";
import styles from "./EmptyState.module.css";
import { projectLabel } from "./sidebarThreads.ts";

interface NewThreadHeroProps {
  readonly project: Project | undefined;
  readonly thread: Thread;
}

const ICON = { size: 12, strokeWidth: 1.75, "aria-hidden": true } as const;

/** 新线程(还没有任何消息)的欢迎区:提示标题和当前项目、工作区信息。输入框在它下面,由 ThreadView 排。 */
export function NewThreadHero({ project, thread }: NewThreadHeroProps) {
  const { t } = useTranslation();
  const scratch = project === undefined || isScratchProject(project);
  const label = project === undefined ? "" : projectLabel(project, t("sidebar.noProject"));
  const { worktree } = thread;
  return (
    <div className={styles.root}>
      <MessageSquare className={styles.icon} size={28} strokeWidth={1.5} aria-hidden />
      <h1 className={styles.title}>
        {scratch ? t("thread.newTitleNoProject") : t("thread.newTitle", { project: label })}
      </h1>
      {project !== undefined && (
        <div className={styles.chips}>
          <span className={styles.chip} title={project.rootPath}>
            {scratch ? <MessageSquareDashed {...ICON} /> : <Folder {...ICON} />}
            <span>{label}</span>
          </span>
          {worktree !== undefined ? (
            <span className={styles.chip} title={t("thread.worktreeHint")}>
              <GitBranch {...ICON} />
              <span>{worktree.branch}</span>
            </span>
          ) : (
            project.isGit && (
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
