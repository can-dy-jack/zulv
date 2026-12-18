import type { AgentModel } from "@zulv/contracts";

export type CostMetric = "input" | "cacheRead" | "output" | "multiplier" | "allowance";

export const USD_COST_METRICS: ReadonlyArray<"input" | "cacheRead" | "output"> = [
  "input",
  "cacheRead",
  "output",
];

export interface PriceBounds {
  readonly min: number;
  readonly max: number;
}

/**
 * 当前 Provider 里带价格的模型太少或跨度太窄时的参考锚点:
 * - input / cacheRead / output: 美元 / 1M tokens
 * - multiplier: 积分倍率
 * - allowance: 每次请求占 5 小时窗口额度的比例(1 / requestsPer5h,越大越耗额度)
 */
const DEFAULT_BOUNDS: Readonly<Record<CostMetric, PriceBounds>> = {
  input: { min: 0.05, max: 20 },
  cacheRead: { min: 0.01, max: 2 },
  output: { min: 0.2, max: 100 },
  multiplier: { min: 0.05, max: 2 },
  allowance: { min: 1 / 10_000, max: 1 / 100 },
};

/** 付费模型在渐变条上的左起点(0 留给免费模型,拉开免费和低价的视觉间隔)。 */
const PAID_START = 0.12;
const MIN_SPREAD_RATIO = 4;

/** 取出模型在某个维度上的计费强度值(越大越贵/越耗额度);免费模型在美元维度统一为 0,不知道为 null。 */
export function modelMetricPrice(model: AgentModel | undefined, metric: CostMetric): number | null {
  if (model === undefined) return null;
  if (metric === "allowance") {
    const reqs = model.allowance?.requestsPer5h;
    return reqs !== undefined && Number.isFinite(reqs) && reqs > 0 ? 1 / reqs : null;
  }
  if (metric === "multiplier") {
    const raw = model.pricing?.multiplier;
    return raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : null;
  }
  if (model.free === true) return 0;
  const pricing = model.pricing;
  if (pricing === undefined) return null;
  const raw =
    metric === "input"
      ? pricing.input
      : metric === "cacheRead"
        ? pricing.cacheRead
        : pricing.output;
  return raw !== undefined && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/**
 * 当前模型在价格面板里可以展示的维度:
 * - 免费模型: 美元三维度(全 $0,停在最左绿色);
 * - 共用额度订阅模型(如 opencode Go): 优先按额度消耗速度定位,避免和美元单价混淆;
 * - 其余有美元单价的模型: 展示已有美元维度;
 * - 倍率计费模型(如 Kiro): 展示倍率维度。
 */
export function availableCostMetrics(model: AgentModel | undefined): CostMetric[] {
  if (model === undefined) return [];
  if (model.free === true) return [...USD_COST_METRICS];
  if (modelMetricPrice(model, "allowance") !== null) return ["allowance"];
  const usd = USD_COST_METRICS.filter((metric) => modelMetricPrice(model, metric) !== null);
  if (usd.length > 0) return usd;
  return modelMetricPrice(model, "multiplier") !== null ? ["multiplier"] : [];
}

/**
 * 计算某个维度在渐变条上的对数范围:
 * 优先取当前 Provider 所有付费模型的 [min, max];样本不足或跨度太窄时与默认锚点合并,避免圆点挤在一端。
 */
export function metricScaleBounds(
  models: ReadonlyArray<AgentModel>,
  metric: CostMetric,
): PriceBounds {
  const fallback = DEFAULT_BOUNDS[metric];
  let min = Infinity;
  let max = -Infinity;
  let count = 0;
  for (const model of models) {
    const price = modelMetricPrice(model, metric);
    if (price === null || price <= 0) continue;
    if (price < min) min = price;
    if (price > max) max = price;
    count++;
  }
  if (count < 2 || max / min < MIN_SPREAD_RATIO) {
    return count === 0
      ? fallback
      : { min: Math.min(min, fallback.min), max: Math.max(max, fallback.max) };
  }
  return { min, max };
}

/**
 * 把单价、倍率或额度消耗强度映射到渐变条的归一化位置 [0, 1]:
 * - 免费 / 0 → 0(最左端绿色);
 * - 付费 / 正值 → 按对数刻度映射到 [PAID_START, 1],解决跨度几百倍导致的挤压问题。
 */
export function costBarPosition(price: number, bounds: PriceBounds): number {
  if (!Number.isFinite(price) || price <= 0) return 0;
  const lo = Math.log10(Math.max(bounds.min, 1e-6));
  const hi = Math.log10(Math.max(bounds.max, bounds.min * 2));
  if (hi <= lo) return PAID_START;
  const t = Math.min(1, Math.max(0, (Math.log10(price) - lo) / (hi - lo)));
  return PAID_START + t * (1 - PAID_START);
}
