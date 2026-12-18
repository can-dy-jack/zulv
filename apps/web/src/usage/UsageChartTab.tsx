import type { UsageSummaryResult } from "@zulv/contracts";
import { FadeIn } from "../ui/Motion.tsx";
import { TokenComposition } from "./TokenComposition.tsx";
import UsageChart from "./UsageChart.tsx";
import type { Metric } from "./usageFormat.ts";
import type { Dimension } from "./usageSeries.ts";
import styles from "./UsageChartTab.module.css";

interface Props {
  readonly data: UsageSummaryResult;
  readonly metric: Metric;
  readonly dimension: Dimension;
  readonly onDimension: (dimension: Dimension) => void;
  readonly labelOf: (dimension: Dimension, key: string) => string;
}

/** 图表页:用量堆叠图占满剩余高度,Token 构成条在下面。 */
export default function UsageChartTab({ data, metric, dimension, onDimension, labelOf }: Props) {
  return (
    <FadeIn className={styles.root}>
      <div className={styles.usage}>
        <UsageChart
          series={data.series}
          metric={metric}
          dimension={dimension}
          onDimension={onDimension}
          labelOf={labelOf}
        />
      </div>
      <div className={styles.composition}>
        <TokenComposition totals={data.totals} />
      </div>
    </FadeIn>
  );
}
