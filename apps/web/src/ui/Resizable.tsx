import type { ReactNode, Ref } from "react";
import {
  Group,
  Panel,
  Separator,
  useDefaultLayout,
  type PanelImperativeHandle,
} from "react-resizable-panels";
import styles from "./Resizable.module.css";

export { usePanelRef, type PanelImperativeHandle } from "react-resizable-panels";

let intentUntil = 0;

/**
 * 按钮触发的收起/展开也是用户的选择,要被记住。库默认只把拖拽/键盘引起的变化当作用户操作,
 * 窗口缩放、挂载时的约束调整(比如窗口很窄被迫收起)不记录,否则会把被挤坏的布局存下来。
 */
export function withUserIntent(action: () => void) {
  intentUntil = Date.now() + 500;
  action();
}

interface SplitGroupProps {
  /** 布局持久化的 key:同一个 id 的分栏共用一份记忆。 */
  readonly id: string;
  readonly orientation: "horizontal" | "vertical";
  /** 条件渲染的面板要在这里列全当前存在的 id,记忆的布局才能对得上。 */
  readonly panelIds?: ReadonlyArray<string>;
  readonly children: ReactNode;
  readonly className?: string;
}

/** 可拖拽分栏容器:各面板的尺寸写进 localStorage,下次打开还原。 */
export function SplitGroup({ id, orientation, panelIds, children, className }: SplitGroupProps) {
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: `zulv.layout.${id}`,
    panelIds: panelIds === undefined ? undefined : [...panelIds],
    storage: localStorage,
  });
  return (
    <Group
      id={id}
      orientation={orientation}
      className={className}
      defaultLayout={defaultLayout}
      onLayoutChanged={(layout, meta) => {
        if (meta.isUserInteraction || Date.now() < intentUntil) onLayoutChanged(layout, meta);
      }}
      resizeTargetMinimumSize={{ coarse: 20, fine: 8 }}
    >
      {children}
    </Group>
  );
}

interface SplitPanelProps {
  readonly id: string;
  readonly children: ReactNode;
  readonly defaultSize?: number | string;
  readonly minSize?: number | string;
  readonly maxSize?: number | string;
  readonly collapsible?: boolean;
  /** 窗口缩放时保持像素宽度(侧栏),默认按比例缩放。 */
  readonly fixedPixels?: boolean;
  readonly panelRef?: Ref<PanelImperativeHandle | null>;
  readonly onSize?: (size: { readonly asPercentage: number; readonly inPixels: number }) => void;
  /**
   * 暂时让出全部宽度(右侧面板"最大化"时的对话区):只用 CSS 压成 0 宽,内容不卸载,
   * 分栏库记的尺寸也不动,取消后原样回来,不会写进记忆的布局。
   */
  readonly away?: boolean;
}

/** 面板内容区是个纵向 flex 容器,子元素用 `flex: 1; min-height: 0` 撑满即可。 */
export function SplitPanel({ fixedPixels, onSize, away = false, ...props }: SplitPanelProps) {
  return (
    <Panel
      {...props}
      {...{ "data-away": away || undefined }}
      className={styles.panel}
      groupResizeBehavior={fixedPixels === true ? "preserve-pixel-size" : "preserve-relative-size"}
      onResize={onSize}
    />
  );
}

/** 分隔条:视觉上 1px,命中区更宽;声明 no-drag,否则标题栏拖拽区会吃掉它顶部的点击。 */
export function SplitHandle({
  orientation,
  hidden = false,
}: {
  readonly orientation: "horizontal" | "vertical";
  /** 旁边的面板 `away` 时藏起来(那时拖它没有意义)。 */
  readonly hidden?: boolean;
}) {
  return (
    <Separator
      className={`${styles.handle} ${orientation === "horizontal" ? styles.column : styles.row} ${hidden ? styles.hidden : ""} no-drag`}
    />
  );
}
