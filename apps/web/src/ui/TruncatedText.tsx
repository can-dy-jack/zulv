import { useRef, useState } from "react";
import { Tooltip } from "./Tooltip.tsx";

/**
 * 单行文字,放不下时由 `className` 打省略号;只有真的被截断,悬停才提示全文。
 */
export function TruncatedText({
  text,
  className,
}: {
  readonly text: string;
  readonly className: string | undefined;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <Tooltip
      side="top"
      open={open}
      // 打开的那一刻才量:宽度随面板拖动、字号档位变化
      onOpenChange={(next) => {
        const element = ref.current;
        setOpen(next && element !== null && element.scrollWidth > element.clientWidth);
      }}
      trigger={
        <span ref={ref} className={className}>
          {text}
        </span>
      }
    >
      {text}
    </Tooltip>
  );
}
