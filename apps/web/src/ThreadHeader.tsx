import { GitBranch, SquareTerminal } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./ThreadHeader.module.css";

type ConnectionStatus = "connecting" | "open" | "waiting-retry" | "closed";

const connectionLabels: Record<ConnectionStatus, string> = {
  connecting: "连接中",
  open: "正常",
  "waiting-retry": "重连中",
  closed: "已断开",
};

interface ThreadHeaderProps {
  readonly title: string;
  readonly worktree: { readonly branch: string; readonly path: string } | undefined;
  readonly connection: ConnectionStatus;
  readonly synced: boolean;
  /** 有终端权限时才显示终端开关。 */
  readonly terminalOpen: boolean | null;
  readonly onToggleTerminal: () => void;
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
  children,
}: ThreadHeaderProps) {
  const healthy = connection === "open" && synced;
  const detail = `连接:${connectionLabels[connection]} · 同步:${synced ? "已同步" : "未同步"}`;
  return (
    <header className={`thread-header ${styles.root}`}>
      <div className={styles.title}>
        <span className={styles.name} title={title}>
          {title}
        </span>
        {worktree !== undefined && (
          <span className={styles.branch} title={worktree.path}>
            <GitBranch size={11} strokeWidth={1.75} aria-hidden />
            {worktree.branch}
          </span>
        )}
      </div>
      <div className={styles.actions}>
        <span className={styles.status} data-healthy={healthy} title={detail}>
          <span className={styles.dot} />
          {!healthy && (
            <span>{connection !== "open" ? connectionLabels[connection] : "未同步"}</span>
          )}
        </span>
        {terminalOpen !== null && (
          <button
            type="button"
            className={styles.iconButton}
            aria-label={terminalOpen ? "隐藏终端" : "打开终端"}
            title={terminalOpen ? "隐藏终端" : "打开终端"}
            aria-pressed={terminalOpen}
            onClick={onToggleTerminal}
          >
            <SquareTerminal size={16} strokeWidth={1.75} aria-hidden />
          </button>
        )}
        {children}
      </div>
    </header>
  );
}
