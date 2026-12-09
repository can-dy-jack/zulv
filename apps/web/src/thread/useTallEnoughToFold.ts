import { useLayoutEffect, useRef, useState } from "react";

/** 收起时的高度,和 Timeline.module.css 里 `.userFolded` 的 max-height 一致。 */
export const FOLDED_HEIGHT_PX = 176;

/**
 * 照 Dispatch:`ref` 放在没被裁切的内容上,内容至少有收起高度的两倍才值得收起,
 * 这样点开时屏幕上的内容至少翻一倍。ResizeObserver 在浏览器布局之后、绘制之前回调,首帧就是收起的。
 */
export function useTallEnoughToFold<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [tallEnough, setTallEnough] = useState(false);
  useLayoutEffect(() => {
    const content = ref.current;
    if (content === null) return;
    const observer = new ResizeObserver((entries) => {
      const height = entries.at(-1)?.borderBoxSize[0]?.blockSize ?? content.offsetHeight;
      setTallEnough(height >= FOLDED_HEIGHT_PX * 2);
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);
  return { ref, tallEnough };
}
