import type { ReactNode, Ref } from "react";
import { useFonts } from "../theme/index.ts";
import {
  SplitGroup,
  SplitHandle,
  SplitPanel,
  type PanelImperativeHandle,
} from "../ui/Resizable.tsx";

/** 侧栏顶行最右边的全局搜索按钮占的宽度(按钮 + 右边距 + 和左边控件的间隔),最大字号档的按钮也放得下。 */
const SIDEBAR_SEARCH_SLOT = 44;

/**
 * 侧栏最窄也要容得下浮在它顶部的标题栏控件(红绿灯 + 收起按钮 + 前进后退)和它自己顶行最右边的搜索按钮,
 * 否则控件会溢出到主区上、两边会叠在一起。
 */
function sidebarMinWidth() {
  const style = getComputedStyle(document.documentElement);
  const px = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0;
  return Math.max(
    200,
    px("--traffic-light-width") + px("--titlebar-controls-width") + SIDEBAR_SEARCH_SLOT,
  );
}

interface ShellLayoutProps {
  readonly sidebar: ReactNode;
  readonly children: ReactNode;
  /** 能不能把侧栏拖到收起(主界面可以,有收起按钮的页面才开)。 */
  readonly collapsible?: boolean;
  readonly sidebarRef?: Ref<PanelImperativeHandle | null>;
  readonly onSidebarSize?: (size: {
    readonly asPercentage: number;
    readonly inPixels: number;
  }) => void;
}

/**
 * 左侧栏 + 主区的两栏布局,主界面和用量页共用:两处用同一份记忆的布局(`zulv.layout.shell`),
 * 所以侧栏宽度一致,在哪里拖动另一处也跟着变。
 */
export function ShellLayout({
  sidebar,
  children,
  collapsible = false,
  sidebarRef,
  onSidebarSize,
}: ShellLayoutProps) {
  // 界面字号的档位会改标题栏控件的宽度(base.css),换档时重新渲染,sidebarMinWidth 才读到新值
  useFonts();
  return (
    <SplitGroup id="shell" orientation="horizontal">
      <SplitPanel
        id="sidebar"
        {...(sidebarRef === undefined ? {} : { panelRef: sidebarRef })}
        defaultSize="260px"
        minSize={`${sidebarMinWidth()}px`}
        maxSize="480px"
        collapsible={collapsible}
        fixedPixels
        {...(onSidebarSize === undefined ? {} : { onSize: onSidebarSize })}
      >
        {sidebar}
      </SplitPanel>
      <SplitHandle orientation="horizontal" />
      <SplitPanel id="main" minSize="360px">
        {children}
      </SplitPanel>
    </SplitGroup>
  );
}
