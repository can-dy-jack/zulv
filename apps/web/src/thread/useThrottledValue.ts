import { useEffect, useRef, useState } from "react";

/** 流式文本每个 token 都变,Markdown 解析和高亮跟不上;`enabled` 时最多每 `ms` 毫秒更新一次(带尾部更新),关掉时立刻跟上。 */
export function useThrottledValue<T>(value: T, ms: number, enabled: boolean): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (!enabled) return;
    const wait = last.current + ms - Date.now();
    const apply = () => {
      last.current = Date.now();
      setShown(value);
    };
    if (wait <= 0) {
      apply();
      return;
    }
    const timer = setTimeout(apply, wait);
    return () => clearTimeout(timer);
  }, [value, ms, enabled]);
  return enabled ? shown : value;
}
