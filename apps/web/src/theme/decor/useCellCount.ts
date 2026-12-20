import { useEffect, useRef, useState, type RefObject } from "react";

/** 横向重复的摆件(灯串、灯笼串)需要的格数:容器宽度除以单格宽度,向上取整,随容器缩放更新。 */
export function useCellCount(cellWidth: number): [RefObject<HTMLDivElement | null>, number] {
  const root = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const update = () => setCount(Math.ceil(element.clientWidth / cellWidth));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [cellWidth]);
  return [root, count];
}
