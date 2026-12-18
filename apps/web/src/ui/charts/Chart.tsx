import { useLayoutEffect, useRef } from "react";
import { createChart, type ChartOption } from "./chartCore.ts";

interface ChartProps {
  readonly option: ChartOption;
  readonly label: string;
  readonly className?: string | undefined;
}

/** 外层 CSS 决定尺寸。筛选、主题切换只换配置，不重建实例。 */
export function Chart({ option, label, className }: ChartProps) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ReturnType<typeof createChart> | null>(null);

  useLayoutEffect(() => {
    const element = host.current!;
    const instance = createChart(element);
    chart.current = instance;
    const observer = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = element;
      if (!clientWidth || !clientHeight) return;
      if (instance.getWidth() !== clientWidth || instance.getHeight() !== clientHeight) {
        instance.resize();
      }
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    // 切换指标时系列数量、坐标轴方向都可能变化，不保留上一份配置。
    chart.current?.setOption(option, { notMerge: true });
  }, [option]);

  return <div ref={host} role="img" aria-label={label} className={className} />;
}
