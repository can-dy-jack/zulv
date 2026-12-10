import { ArrowLeft, ArrowRight, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { formatShortcut, isMacPlatform, SHORTCUTS } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { useHistoryNav } from "./historyNav.ts";
import styles from "./Titlebar.module.css";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

interface TitlebarProps {
  readonly sidebarCollapsed: boolean;
  readonly onToggleSidebar: () => void;
}

const TOGGLE_ICON = { size: 16, strokeWidth: 1.75, "aria-hidden": true } as const;
const NAV_ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;

/**
 * 红绿灯右侧的一排控件:收起/展开侧栏、应用名、前进后退。
 * 浮在侧栏顶部(收起后浮在主区顶部)之上,所以侧栏收起时它不会跟着消失。
 * 按钮显式声明 no-drag:下面的标题栏是拖拽区,不挖掉就点不到。
 */
export function Titlebar({ sidebarCollapsed, onToggleSidebar }: TitlebarProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const { canGoBack, canGoForward, back, forward } = useHistoryNav();
  const SidebarIcon = sidebarCollapsed ? PanelLeftOpen : PanelLeftClose;
  const sidebarLabel = sidebarCollapsed
    ? t("titlebar.expandSidebar")
    : t("titlebar.collapseSidebar");
  const backLabel = t("titlebar.back");
  const forwardLabel = t("titlebar.forward");
  return (
    <div className={styles.root}>
      <Tooltip
        align="start"
        trigger={
          <Button
            variant="ghost"
            icon
            className={styles.button}
            aria-label={sidebarLabel}
            onClick={onToggleSidebar}
          >
            <SidebarIcon {...TOGGLE_ICON} />
          </Button>
        }
      >
        {`${sidebarLabel} (${formatShortcut(SHORTCUTS["toggle-sidebar"].keys, mac)})`}
      </Tooltip>
      <span className={styles.brand}>
        <img className={styles.logo} src="/favicon.svg" alt="" draggable={false} />
        <span className={styles.name}>Zulv</span>
      </span>
      <div className={styles.nav}>
        <Tooltip
          disabled={!canGoBack}
          trigger={
            <Button
              variant="ghost"
              icon
              className={styles.button}
              aria-label={backLabel}
              disabled={!canGoBack}
              onClick={back}
            >
              <ArrowLeft {...NAV_ICON} />
            </Button>
          }
        >
          {`${backLabel} (${formatShortcut(SHORTCUTS["go-back"].keys, mac)})`}
        </Tooltip>
        <Tooltip
          disabled={!canGoForward}
          trigger={
            <Button
              variant="ghost"
              icon
              className={styles.button}
              aria-label={forwardLabel}
              disabled={!canGoForward}
              onClick={forward}
            >
              <ArrowRight {...NAV_ICON} />
            </Button>
          }
        >
          {`${forwardLabel} (${formatShortcut(SHORTCUTS["go-forward"].keys, mac)})`}
        </Tooltip>
      </div>
    </div>
  );
}
