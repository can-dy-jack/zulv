import { useCallback, useLayoutEffect, useState } from "react";
import { columnsFor } from "./columns.ts";

const INITIAL_COLUMNS = 3;

/** 量一个元素的宽度算列数(元素变宽变窄时跟着变)。返回挂到元素上的 ref 回调和当前列数。 */
export function useColumnCount(): readonly [(element: HTMLElement | null) => void, number] {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const [columns, setColumns] = useState(INITIAL_COLUMNS);
  const ref = useCallback((next: HTMLElement | null) => setElement(next), []);

  useLayoutEffect(() => {
    if (element === null) return;
    const measure = () => setColumns(columnsFor(element.clientWidth));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);

  return [ref, columns];
}
