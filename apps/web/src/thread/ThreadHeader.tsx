import {
  isScratchProject,
  MAX_THREAD_TITLE_CHARS,
  type MessageRef,
  type Project,
} from "@zulv/contracts";
import {
  ChevronDown,
  Copy,
  FileDiff,
  GitBranch,
  Pencil,
  RefreshCw,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import { useState, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { serverMessage } from "../i18n/messages.ts";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { projectLabel } from "../sidebar/sidebarThreads.ts";
import styles from "./ThreadHeader.module.css";
import { Button } from "../ui/Button.tsx";
import { Menu } from "../ui/Menu.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

type ConnectionStatus = "connecting" | "open" | "waiting-retry" | "closed";

/** 标题的操作;没有(只读连接)就只显示标题。 */
interface TitleActions {
  readonly renaming: boolean;
  readonly onStartRename: () => void;
  readonly onCancelRename: () => void;
  readonly onRename: (title: string) => void;
  /** 没有消息可起标题、或已经在生成时没有这一项。 */
  readonly onRegenerate: (() => void) | undefined;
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
  readonly connection: ConnectionStatus;
  readonly synced: boolean;
  /** 有终端权限时才显示终端开关。 */
  readonly terminalOpen: boolean | null;
  readonly onToggleTerminal: () => void;
  /** 打开整分支 diff(worktree 线程的分支菜单项)。 */
  readonly onOpenBranchDiff: () => void;
  /** 右侧的其他操作(删除线程等)。 */
  readonly children?: ReactNode;
}

/**
 * 线程顶栏:标题和分支在左,右边是状态和操作。
 * 连接、同步都正常时只显示一个绿点,不占文字;出问题才展开成文字。
 */
/** 就地改名的输入框:回车或失焦提交,Esc 取消;空的或没变的不提交。 */
function TitleInput({
  title,
  label,
  onCommit,
  onCancel,
}: {
  readonly title: string;
  readonly label: string;
  readonly onCommit: (title: string) => void;
  readonly onCancel: () => void;
}) {
  const [draft, setDraft] = useState(title);
  const [done, setDone] = useState(false);
  const finish = (commit: boolean) => {
    if (done) return;
    setDone(true);
    const next = draft.trim();
    if (commit && next !== "" && next !== title) onCommit(next);
    else onCancel();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      finish(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      finish(false);
    }
  };
  return (
    <input
      className={`${styles.titleInput} no-drag`}
      value={draft}
      aria-label={label}
      maxLength={MAX_THREAD_TITLE_CHARS}
      spellCheck={false}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => finish(true)}
    />
  );
}

export function ThreadHeader({
  title,
  projectId,
  project,
  generating,
  titleError,
  titleActions,
  worktree,
  connection,
  synced,
  terminalOpen,
  onToggleTerminal,
  onOpenBranchDiff,
  children,
}: ThreadHeaderProps) {
  const { t } = useTranslation();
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
  const terminalLabel = terminalOpen
    ? t("thread.header.hideTerminal")
    : t("thread.header.showTerminal");
  return (
    <header className={`thread-header ${styles.root}`}>
      <div className={styles.title}>
        {shownProject !== undefined && (
          <>
            <Tooltip
              side="bottom"
              align="start"
              trigger={
                <button type="button" className={`${styles.project} no-drag`}>
                  <ProjectIcon project={shownProject} size={13} />
                  <span className={styles.projectName}>
                    {projectLabel(shownProject, t("sidebar.noProject"))}
                  </span>
                </button>
              }
            >
              {projectLabel(shownProject, t("sidebar.noProject"))}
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
            trigger={
              <Button
                variant="ghost"
                size="sm"
                className={styles.titleButton}
                aria-label={t("thread.header.titleMenu")}
                data-title-menu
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
                onSelect: titleActions.onStartRename,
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
        {worktree !== undefined && (
          <Menu
            align="start"
            trigger={
              <button type="button" className={`${styles.branch} no-drag`} title={worktree.path}>
                <GitBranch size={11} strokeWidth={1.75} aria-hidden />
                {worktree.branch}
              </button>
            }
            items={[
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
            ]}
          />
        )}
      </div>
      <div className={styles.actions}>
        <span className={styles.status} data-healthy={healthy} title={detail}>
          <span className={styles.dot} />
          {!healthy && (
            <span>{connection !== "open" ? t(`status.connection.${connection}`) : syncLabel}</span>
          )}
        </span>
        {terminalOpen !== null && (
          <Button
            variant="ghost"
            icon
            aria-label={terminalLabel}
            title={terminalLabel}
            aria-pressed={terminalOpen}
            onClick={onToggleTerminal}
          >
            <SquareTerminal size={16} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
        {children}
      </div>
    </header>
  );
}
