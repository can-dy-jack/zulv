import { isScratchProject, type GitStatus, type MessageRef, type Project } from "@zulv/contracts";
import {
  ChevronDown,
  Copy,
  FileDiff,
  GitBranch,
  GitCompare,
  Pencil,
  RefreshCw,
  TriangleAlert,
} from "lucide-react";
import { useState, type MouseEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { serverMessage } from "../i18n/messages.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { projectLabel } from "../sidebar/sidebarThreads.ts";
import styles from "./ThreadHeader.module.css";
import { Button } from "../ui/Button.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import { aheadBehindText, branchLabel, changedFiles, OPERATION_KEYS } from "./gitBadge.ts";
import { TitleInput } from "./TitleInput.tsx";

type ConnectionStatus = "connecting" | "open" | "waiting-retry" | "closed";

/**
 * 标题菜单:点标题打开,右键顶栏也打开,双击标题直接改名。
 * 没有(只读连接)就只显示标题。
 */
interface TitleActions {
  readonly renaming: boolean;
  readonly onStartRename: () => void;
  readonly onCancelRename: () => void;
  readonly onRename: (title: string) => void;
  /** 没有消息可起标题、或已经在生成时没有这一项。 */
  readonly onRegenerate: (() => void) | undefined;
  /** 排在改名、重新生成标题后面的线程操作(收纳、复制、删除)。 */
  readonly items: ReadonlyArray<MenuItem>;
}

interface ThreadHeaderProps {
  readonly title: string;
  /** 线程所属的项目;"无项目"(scratch)在列表还没同步到时用 projectId 兜底显示。 */
  readonly projectId: string;
  readonly project: Project | undefined;
  /** 正在自动生成标题。 */
  readonly generating: boolean;
  /** 上次自动生成标题失败的原因。 */
  readonly titleError: MessageRef | undefined;
  readonly titleActions: TitleActions | null;
  readonly worktree: { readonly branch: string; readonly path: string } | undefined;
  /** 工作目录的 Git 状态;不是 Git 项目、worktree 还没建好、还没读到时为 null。 */
  readonly gitStatus: GitStatus | null;
  readonly connection: ConnectionStatus;
  readonly synced: boolean;
  /** 打开整分支 diff(worktree 线程的分支菜单项)。 */
  readonly onOpenBranchDiff: () => void;
  /** 打开最近一轮的改动(本地线程的分支菜单项);不给就没有这一项。 */
  readonly onOpenChanges?: (() => void) | undefined;
  /** 并行方案里的第几个(共几个);不是并行方案为 null。 */
  readonly attempt?: { readonly index: number; readonly count: number } | null | undefined;
  /** 打开并行方案的对比。 */
  readonly onOpenAttempts?: (() => void) | undefined;
  /** 打开源代码管理面板(分支菜单项);不给就没有这一项。 */
  readonly onOpenGit?: (() => void) | undefined;
  /** 点项目名在这个项目里新建对话;不传就只是个提示。 */
  readonly onNewThreadInProject?: (() => void) | undefined;
  /** 右边给浮在顶栏右上角的控件(`PanelControls` / `ThreadControls`)留出位置。 */
  readonly reserveControls?: boolean;
}

/**
 * 线程顶栏:项目 / 标题 / 分支在左,对线程的操作都在标题菜单里。
 * 右上角的终端、diff 开关不在这里,见 `PanelControls`。
 * 连接、同步都正常时右边什么都不显示;出问题才显示红点和文字。
 */
export function ThreadHeader({
  title,
  projectId,
  project,
  generating,
  titleError,
  titleActions,
  worktree,
  gitStatus,
  connection,
  synced,
  onOpenBranchDiff,
  onOpenChanges,
  onOpenGit,
  attempt,
  onOpenAttempts,
  onNewThreadInProject,
  reserveControls = false,
}: ThreadHeaderProps) {
  const { t } = useTranslation();
  const [menuOpen, setMenuOpen] = useState(false);
  // 项目列表还没同步到时,"无项目"也要能显示(图标和名称都只看 id)
  const shownProject =
    project ??
    (isScratchProject({ id: projectId })
      ? { id: projectId, name: "", rootPath: "", isGit: false }
      : undefined);
  const healthy = connection === "open" && synced;
  const syncLabel = synced ? t("thread.header.synced") : t("thread.header.notSynced");
  const detail = t("thread.header.detail", {
    connection: t(`status.connection.${connection}`),
    sync: syncLabel,
  });
  const startRename = () => {
    setMenuOpen(false);
    titleActions?.onStartRename();
  };
  // 右键顶栏打开同一个标题菜单(改名时不拦,输入框要用系统菜单)
  const onContextMenu = (event: MouseEvent) => {
    if (titleActions === null || titleActions.renaming) return;
    event.preventDefault();
    setMenuOpen(true);
  };
  const onTitleDoubleClick = (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    startRename();
  };
  const branch = branchLabel(gitStatus, worktree?.branch);
  const projectName =
    shownProject === undefined ? "" : projectLabel(shownProject, t("sidebar.noProject"));
  return (
    <header
      className={`thread-header ${styles.root}`}
      data-reserve-controls={reserveControls || undefined}
      onContextMenu={onContextMenu}
    >
      <div className={styles.title}>
        {shownProject !== undefined && (
          <>
            <Tooltip
              side="bottom"
              align="start"
              trigger={
                <button
                  type="button"
                  className={`${styles.project} no-drag`}
                  aria-label={
                    onNewThreadInProject === undefined
                      ? projectName
                      : t("thread.header.newThreadIn", { project: projectName })
                  }
                  data-clickable={onNewThreadInProject !== undefined || undefined}
                  onClick={onNewThreadInProject}
                >
                  <ProjectIcon project={shownProject} size={13} />
                  <span className={styles.projectName}>{projectName}</span>
                </button>
              }
            >
              {onNewThreadInProject === undefined
                ? projectName
                : t("thread.header.newThreadIn", { project: projectName })}
              {shownProject.rootPath === "" ? null : `\n${shownProject.rootPath}`}
            </Tooltip>
            <span className={styles.crumbSep} aria-hidden>
              /
            </span>
          </>
        )}
        {titleActions?.renaming === true ? (
          <TitleInput
            title={title}
            label={t("thread.header.renameLabel")}
            className={styles.titleInput}
            onCommit={titleActions.onRename}
            onCancel={titleActions.onCancelRename}
          />
        ) : titleActions === null ? (
          <span className={styles.name} title={title} data-generating={generating || undefined}>
            {title}
          </span>
        ) : (
          <Menu
            align="start"
            modal={false}
            open={menuOpen}
            onOpenChange={setMenuOpen}
            trigger={
              <Button
                variant="ghost"
                size="sm"
                className={styles.titleButton}
                aria-label={t("thread.header.titleMenu")}
                data-title-menu
                onDoubleClick={onTitleDoubleClick}
              >
                <span
                  className={styles.name}
                  title={generating ? t("thread.header.titleGenerating") : title}
                  data-generating={generating || undefined}
                >
                  {title}
                </span>
                <ChevronDown size={12} strokeWidth={1.75} aria-hidden />
              </Button>
            }
            items={[
              {
                label: t("thread.header.rename"),
                icon: <Pencil size={14} strokeWidth={1.75} aria-hidden />,
                onSelect: startRename,
              },
              ...(titleActions.onRegenerate === undefined
                ? []
                : [
                    {
                      label: t("thread.header.regenerateTitle"),
                      icon: <RefreshCw size={14} strokeWidth={1.75} aria-hidden />,
                      onSelect: titleActions.onRegenerate,
                    },
                  ]),
              ...titleActions.items,
            ]}
          />
        )}
        {titleError !== undefined && (
          <span
            className={styles.titleError}
            title={`${t("thread.header.titleFailed")}: ${serverMessage(titleError)}`}
          >
            <TriangleAlert size={13} strokeWidth={1.75} aria-hidden />
          </span>
        )}
        {branch !== null && (
          <Menu
            align="start"
            trigger={
              <button
                type="button"
                className={`${styles.branch} no-drag`}
                title={worktree?.path}
                data-git-branch=""
              >
                <GitBranch size={11} strokeWidth={1.75} aria-hidden />
                <span className={styles.branchName}>{branch}</span>
                {gitStatus !== null && <GitMeta status={gitStatus} />}
              </button>
            }
            items={[
              ...(onOpenGit === undefined
                ? []
                : [
                    {
                      label: t("thread.header.openGit"),
                      icon: <GitBranch size={14} strokeWidth={1.75} aria-hidden />,
                      onSelect: onOpenGit,
                    },
                  ]),
              ...(worktree === undefined
                ? onOpenChanges === undefined
                  ? []
                  : [
                      {
                        label: t("thread.header.viewChanges"),
                        icon: <FileDiff size={14} strokeWidth={1.75} aria-hidden />,
                        onSelect: onOpenChanges,
                      },
                    ]
                : [
                    {
                      label: t("thread.header.branchDiff"),
                      icon: <FileDiff size={14} strokeWidth={1.75} aria-hidden />,
                      onSelect: onOpenBranchDiff,
                    },
                    {
                      label: t("thread.header.copyPath"),
                      icon: <Copy size={14} strokeWidth={1.75} aria-hidden />,
                      onSelect: () => void navigator.clipboard?.writeText(worktree.path),
                    },
                  ]),
              {
                label: t("thread.header.copyBranch"),
                icon: <Copy size={14} strokeWidth={1.75} aria-hidden />,
                onSelect: () => void navigator.clipboard?.writeText(branch),
              },
            ]}
          />
        )}
        {attempt != null && onOpenAttempts !== undefined && (
          <button
            type="button"
            className={`${styles.attempts} no-drag`}
            title={t("attempts.compare")}
            data-attempts
            onClick={onOpenAttempts}
          >
            <GitCompare size={11} strokeWidth={1.75} aria-hidden />
            {t("attempts.attempt", attempt)}
          </button>
        )}
      </div>
      {!healthy && (
        <div className={styles.actions}>
          <span className={styles.status} title={detail}>
            <span className={styles.dot} />
            <span>{connection !== "open" ? t(`status.connection.${connection}`) : syncLabel}</span>
          </span>
        </div>
      )}
    </header>
  );
}

/** 分支 chip 里分支名后面的小字:改动文件数、领先落后、进行中的操作、冲突。 */
function GitMeta({ status }: { readonly status: GitStatus }) {
  const { t } = useTranslation();
  const changes = changedFiles(status);
  const arrows = aheadBehindText(status);
  const { conflicted } = status.counts;
  return (
    <>
      {status.operation !== null && (
        <span className={styles.gitWarn}>
          {t(`thread.header.operation.${OPERATION_KEYS[status.operation]}`)}
        </span>
      )}
      {conflicted > 0 && (
        <span className={styles.gitDanger}>
          {t("thread.header.conflicts", { count: conflicted })}
        </span>
      )}
      {arrows !== null && (
        <span
          className={styles.gitMeta}
          title={t("thread.header.aheadBehind", {
            ahead: status.ahead ?? 0,
            behind: status.behind ?? 0,
            upstream: status.upstream ?? "",
          })}
        >
          {arrows}
        </span>
      )}
      {changes > 0 && (
        <span className={styles.gitChanges} title={t("thread.header.changes", { count: changes })}>
          {changes}
        </span>
      )}
    </>
  );
}
