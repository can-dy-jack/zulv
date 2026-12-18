import { ArrowLeft, ArrowRight, PanelLeft } from "lucide-react";
import { isMacPlatform, useShortcuts, withShortcutHint } from "../commands/shortcuts.ts";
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
 * 红绿灯右侧的一排控件:收起/展开侧栏、前进后退。
 * 浮在侧栏顶部(收起后浮在主区顶部)之上,所以侧栏收起时它不会跟着消失。
 * 全局搜索在侧栏自己的顶行最右边(Sidebar 的 `.toolbar`):它跟着侧栏宽度走、跟着侧栏一起收起。
 * 按钮显式声明 no-drag:下面的标题栏是拖拽区,不挖掉就点不到。
 */
export function Titlebar({ sidebarCollapsed, onToggleSidebar }: TitlebarProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const { bindings: shortcuts } = useShortcuts();
  const { canGoBack, canGoForward, back, forward } = useHistoryNav();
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
            <PanelLeft {...TOGGLE_ICON} />
          </Button>
        }
      >
        {withShortcutHint(sidebarLabel, shortcuts["toggle-sidebar"], mac)}
      </Tooltip>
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
          {withShortcutHint(backLabel, shortcuts["go-back"], mac)}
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
          {withShortcutHint(forwardLabel, shortcuts["go-forward"], mac)}
        </Tooltip>
      </div>
    </div>
  );
}
