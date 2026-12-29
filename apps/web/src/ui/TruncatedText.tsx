import { useRef, useState } from "react";
import { Tooltip } from "./Tooltip.tsx";

/**
 * 不能比 `scrollWidth > clientWidth`:两个都取整,只超出不到半个像素时省略号已经出来了、两个数却相等。
 * 用带小数的宽度比(Range 量到的是省略前的整段文字)。
 */
function isTruncated(element: HTMLElement): boolean {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect().width - element.getBoundingClientRect().width > 0.01;
}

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
        setOpen(next && ref.current !== null && isTruncated(ref.current));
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
