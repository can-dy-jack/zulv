import { Maximize2, Minimize2, PanelRight, Search } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { formatShortcut, isMacPlatform, SHORTCUTS } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./PanelControls.module.css";

interface PanelControlsProps {
  /** 右侧面板(终端、diff 都是里面的标签页)开没开。 */
  readonly panelOpen: boolean;
  readonly onTogglePanel: () => void;
  /** 右侧面板开着时才有:最大化 = 收起对话区,让右侧面板占满。 */
  readonly maximize: { readonly maximized: boolean; readonly onToggle: () => void } | null;
  /** 当前对话 agent 的用量入口,在"在编辑器中打开"左边。 */
  readonly usage?: ReactNode;
  /** 紧挨在右侧面板开关左边的"在编辑器中打开"。 */
  readonly openIn?: ReactNode;
  /** 对话内查找的开关;对话区看不见(还没有消息、右侧面板最大化)时不给。 */
  readonly find?: { readonly open: boolean; readonly onToggle: () => void } | undefined;
}

/**
 * 线程页右上角的面板开关(照 Dispatch 的 WorkspaceTitlebarControls):
 * 固定在线程区的右上角,面板开关时位置不动;右边那块顶栏用 `data-reserve-controls` 给它让位。
 * 自己的宽度写进父元素的 `--panel-controls-width`。
 */
export function PanelControls({
  panelOpen,
  onTogglePanel,
  maximize,
  usage,
  openIn,
  find,
}: PanelControlsProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    const parent = element?.parentElement;
    if (element === null || element === undefined || parent === null || parent === undefined)
      return;
    const sync = () =>
      parent.style.setProperty(
        "--panel-controls-width",
        `${Math.ceil(element.getBoundingClientRect().width)}px`,
      );
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => {
      observer.disconnect();
      parent.style.removeProperty("--panel-controls-width");
    };
  }, []);
  const panelLabel = t("shortcuts.toggle-right-panel");
  const findLabel = t("shortcuts.find-in-thread");
  return (
    <div ref={ref} className={styles.root} data-panel-controls>
      {maximize !== null && (
        <Control
          label={maximize.maximized ? t("thread.panels.restore") : t("thread.panels.maximize")}
          pressed={maximize.maximized}
          onClick={maximize.onToggle}
        >
          {maximize.maximized ? (
            <Minimize2 size={16} strokeWidth={1.75} aria-hidden />
          ) : (
            <Maximize2 size={16} strokeWidth={1.75} aria-hidden />
          )}
        </Control>
      )}
      {find !== undefined && (
        <Control
          label={findLabel}
          tooltip={`${findLabel} (${formatShortcut(SHORTCUTS["find-in-thread"].keys, mac)})`}
          pressed={find.open}
          onClick={find.onToggle}
          data-panel-toggle="find"
        >
          <Search size={16} strokeWidth={1.75} aria-hidden />
        </Control>
      )}
      {usage}
      {openIn}
      <Control
        label={panelLabel}
        tooltip={`${panelLabel} (${formatShortcut(SHORTCUTS["toggle-right-panel"].keys, mac)})`}
        pressed={panelOpen}
        onClick={onTogglePanel}
        data-panel-toggle="right"
      >
        <PanelRight size={16} strokeWidth={1.75} aria-hidden />
      </Control>
    </div>
  );
}

function Control({
  label,
  tooltip = label,
  pressed,
  onClick,
  children,
  ...data
}: {
  readonly label: string;
  readonly tooltip?: string;
  readonly pressed: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly "data-panel-toggle"?: string;
}) {
  return (
    <Tooltip
      side="bottom"
      trigger={
        <Button
          variant="ghost"
          icon
          aria-label={label}
          aria-pressed={pressed}
          onClick={onClick}
          {...data}
        >
          {children}
        </Button>
      }
    >
      {tooltip}
    </Tooltip>
  );
}
