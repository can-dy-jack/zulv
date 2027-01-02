import { HoverCard as HoverCardPrimitive } from "radix-ui";
import type { ReactNode } from "react";
import styles from "./HoverCard.module.css";

interface HoverCardProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** 触发器:必须是一个能接 ref 的单个元素(通常是 a / button)。 */
  readonly trigger: ReactNode;
  /** 预览内容;只在打开时才挂载。 */
  readonly children: ReactNode;
  readonly side?: "top" | "right" | "bottom" | "left";
  readonly align?: "start" | "center" | "end";
  /** `card`:固定宽度、更高,放带图的摘要。 */
  readonly variant?: "card";
}

/** 悬停(或键盘聚焦)触发器时弹出的预览卡片,比 Tooltip 能放富文本。内容带 no-drag:它可能盖在标题栏拖拽区上。 */
export function HoverCard({
  open,
  onOpenChange,
  trigger,
  children,
  side = "top",
  align = "center",
  variant,
}: HoverCardProps) {
  return (
    <HoverCardPrimitive.Root
      open={open}
      onOpenChange={onOpenChange}
      openDelay={250}
      closeDelay={150}
    >
      <HoverCardPrimitive.Trigger asChild>{trigger}</HoverCardPrimitive.Trigger>
      <HoverCardPrimitive.Portal>
        <HoverCardPrimitive.Content
          className={`${styles.content} ${variant === "card" ? styles.card : ""} no-drag`}
          side={side}
          align={align}
          sideOffset={6}
          collisionPadding={8}
        >
          {children}
        </HoverCardPrimitive.Content>
      </HoverCardPrimitive.Portal>
    </HoverCardPrimitive.Root>
  );
}
