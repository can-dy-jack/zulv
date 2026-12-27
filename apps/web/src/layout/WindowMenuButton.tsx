import { titlebarActionUrl } from "@zulv/shared/titlebar";
import { Menu } from "lucide-react";
import type { MouseEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./WindowMenuButton.module.css";

/** Windows 桌面版(标题栏是 Window Controls Overlay)才有:shell-boot.js 在首帧前设好 `data-titlebar`。 */
export const hasWindowsTitlebar = (): boolean =>
  typeof document !== "undefined" && document.documentElement.dataset.titlebar === "overlay";

/**
 * Windows 桌面版左上角的应用菜单按钮:系统菜单栏随标题栏一起去掉了,"帮助 → 打开日志目录""清除内置浏览器数据"
 * 这些只在菜单里的项要从这里点开。菜单由主进程弹出(见 @zulv/shared/titlebar),位置是按钮的左下角。
 * 占的是 macOS 红绿灯那块(`--traffic-light-width`),所以各处给红绿灯让的位置在 Windows 上就是给它让的。
 */
export function WindowMenuButton() {
  const { t } = useTranslation();
  if (!hasWindowsTitlebar()) return null;
  const label = t("titlebar.menu");
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    window.open(titlebarActionUrl({ kind: "menu", x: rect.left, y: rect.bottom }), "_blank");
  };
  return (
    <div className={styles.root}>
      <Tooltip
        align="start"
        trigger={
          <Button
            variant="ghost"
            icon
            className={styles.button}
            aria-label={label}
            aria-haspopup="menu"
            onClick={open}
          >
            <Menu size={16} strokeWidth={1.75} aria-hidden />
          </Button>
        }
      >
        {label}
      </Tooltip>
    </div>
  );
}
