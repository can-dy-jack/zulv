import Maximize2 from "kubai-icons-react/line/icons/maximize";
import Minimize2 from "kubai-icons-react/line/icons/minimize";
import Search from "kubai-icons-react/line/icons/search";
import { PanelRight } from "lucide-react";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { isMacPlatform, useShortcuts, withShortcutHint } from "../commands/shortcuts.ts";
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
  /** 对话的操作(查找、用量、在编辑器中打开);对话区和右侧面板分栏时它们在对话区自己的右上角(`ThreadControls`),不在这里。 */
  readonly threadActions?: ReactNode;
}

interface ThreadActionsProps {
  /** 当前对话 agent 的用量入口,在"在编辑器中打开"左边。 */
  readonly usage?: ReactNode;
  /** 紧挨在用量左边的"在编辑器中打开"。 */
  readonly openIn?: ReactNode;
  /** 对话内查找的开关;对话区看不见(还没有消息、右侧面板最大化)时不给。 */
  readonly find?: { readonly open: boolean; readonly onToggle: () => void } | undefined;
}

/** 把浮动控件自己的宽度写进父元素的 `--panel-controls-width`,给下面那块顶栏让位。 */
function useReserveWidth() {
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
  return ref;
}

/** 对话的操作:查找、用量、在编辑器中打开。 */
export function ThreadActions({ find, usage, openIn }: ThreadActionsProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const { bindings: shortcuts } = useShortcuts();
  const findLabel = t("shortcuts.find-in-thread");
  return (
    <>
      {find !== undefined && (
        <Control
          label={findLabel}
          tooltip={withShortcutHint(findLabel, shortcuts["find-in-thread"], mac)}
          pressed={find.open}
          onClick={find.onToggle}
          data-panel-toggle="find"
        >
          <Search size={16} strokeWidth={1.75} trigger="auto" />
        </Control>
      )}
      {usage}
      {openIn}
    </>
  );
}

/**
 * 线程页右上角的面板控件:最大化(面板开着才有)和右侧面板开关,
 * 固定在线程区的右上角,面板开关时位置不动;右边那块顶栏(面板的标签栏)用 `data-reserve-controls` 给它让位。
 * 对话区和面板分栏时,对话的操作不在这里,而是在对话区自己的右上角(`ThreadControls`)。
 */
export function PanelControls({
  panelOpen,
  onTogglePanel,
  maximize,
  threadActions,
}: PanelControlsProps) {
  const { t } = useTranslation();
  const mac = isMacPlatform();
  const { bindings: shortcuts } = useShortcuts();
  const ref = useReserveWidth();
  const panelLabel = t("shortcuts.toggle-right-panel");
  return (
    <div ref={ref} className={styles.root} data-panel-controls>
      {maximize !== null && (
        <Control
          label={maximize.maximized ? t("thread.panels.restore") : t("thread.panels.maximize")}
          pressed={maximize.maximized}
          onClick={maximize.onToggle}
        >
          {maximize.maximized ? (
            <Minimize2 size={16} strokeWidth={1.75} trigger="auto" />
          ) : (
            <Maximize2 size={16} strokeWidth={1.75} trigger="auto" />
          )}
        </Control>
      )}
      {threadActions}
      <Control
        label={panelLabel}
        tooltip={withShortcutHint(panelLabel, shortcuts["toggle-right-panel"], mac)}
        pressed={panelOpen}
        onClick={onTogglePanel}
        data-panel-toggle="right"
      >
        <PanelRight size={16} strokeWidth={1.75} aria-hidden />
      </Control>
    </div>
  );
}

/**
 * 对话区自己的右上角:和右侧面板分栏时,对话的操作(查找、用量、在编辑器中打开)跟着对话区走,
 * 面板开关和最大化留在最右边、在面板上。宽度写进父元素(对话区)的 `--panel-controls-width`,线程顶栏让位。
 */
export function ThreadControls({ children }: { readonly children: ReactNode }) {
  const ref = useReserveWidth();
  return (
    <div ref={ref} className={styles.root} data-thread-controls>
      {children}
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
