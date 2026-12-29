import { Tooltip as TooltipPrimitive } from "radix-ui";
import type { ReactNode } from "react";
import styles from "./Tooltip.module.css";

/** 全局挂一次(main.tsx):控制延迟显示和连续悬停时的跳过间隔。 */
export function TooltipProvider({ children }: { readonly children: ReactNode }) {
  return (
    <TooltipPrimitive.Provider delayDuration={300} skipDelayDuration={150}>
      {children}
    </TooltipPrimitive.Provider>
  );
}

interface TooltipProps {
  /** 触发器:必须是一个能接 ref 的单个元素(通常是 button)。 */
  readonly trigger: ReactNode;
  /** 提示内容;支持换行。 */
  readonly children: ReactNode;
  readonly side?: "top" | "right" | "bottom" | "left";
  readonly align?: "start" | "center" | "end";
  readonly sideOffset?: number;
  readonly delayDuration?: number;
  readonly disabled?: boolean;
  /** 受控开关(和 `onOpenChange` 一起给);`disabled` 时不看它。 */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/** 悬停提示。内容带 no-drag:它可能盖在标题栏拖拽区上。 */
export function Tooltip({
  trigger,
  children,
  side = "bottom",
  align = "center",
  sideOffset = 4,
  delayDuration,
  disabled = false,
  open,
  onOpenChange,
}: TooltipProps) {
  return (
    <TooltipPrimitive.Root
      {...(disabled ? { open: false } : open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
      {...(delayDuration === undefined ? {} : { delayDuration })}
    >
      <TooltipPrimitive.Trigger asChild>{trigger}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          className={`${styles.content} no-drag`}
          side={side}
          align={align}
          sideOffset={sideOffset}
          collisionPadding={8}
        >
          {children}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
