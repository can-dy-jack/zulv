import { ArrowLeft, ArrowRight, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useHistoryNav } from "./historyNav.ts";
import styles from "./Titlebar.module.css";

interface TitlebarProps {
  readonly sidebarCollapsed: boolean;
  readonly onToggleSidebar: () => void;
}

/**
 * 红绿灯右侧的一排控件:收起/展开侧栏、应用名、前进后退。
 * 浮在侧栏顶部(收起后浮在主区顶部)之上,所以侧栏收起时它不会跟着消失。
 * 按钮显式声明 no-drag:下面的标题栏是拖拽区,不挖掉就点不到。
 */
export function Titlebar({ sidebarCollapsed, onToggleSidebar }: TitlebarProps) {
  const { canGoBack, canGoForward, back, forward } = useHistoryNav();
  const SidebarIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  const sidebarLabel = sidebarCollapsed ? "展开侧栏" : "收起侧栏";
  return (
    <div className={styles.root}>
      <button
        type="button"
        className={`${styles.button} no-drag`}
        aria-label={sidebarLabel}
        title={sidebarLabel}
        onClick={onToggleSidebar}
      >
        <SidebarIcon size={16} strokeWidth={1.75} aria-hidden />
      </button>
      <span className={styles.name}>Zulv</span>
      <div className={styles.nav}>
        <button
          type="button"
          className={`${styles.button} no-drag`}
          aria-label="后退"
          title="后退"
          disabled={!canGoBack}
          onClick={back}
        >
          <ArrowLeft size={16} strokeWidth={1.75} aria-hidden />
        </button>
        <button
          type="button"
          className={`${styles.button} no-drag`}
          aria-label="前进"
          title="前进"
          disabled={!canGoForward}
          onClick={forward}
        >
          <ArrowRight size={16} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
    </div>
  );
}
