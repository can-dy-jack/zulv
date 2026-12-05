import { Copy, FileDiff, GitBranch, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "./i18n/index.ts";
import styles from "./ThreadHeader.module.css";
import { Button } from "./ui/Button.tsx";
import { Menu } from "./ui/Menu.tsx";

type ConnectionStatus = "connecting" | "open" | "waiting-retry" | "closed";

interface ThreadHeaderProps {
  readonly title: string;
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
export function ThreadHeader({
  title,
  worktree,
  connection,
  synced,
  terminalOpen,
  onToggleTerminal,
  onOpenBranchDiff,
  children,
}: ThreadHeaderProps) {
  const { t } = useTranslation();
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
        <span className={styles.name} title={title}>
          {title}
        </span>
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
