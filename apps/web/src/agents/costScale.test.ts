import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  availableCostMetrics,
  costBarPosition,
  metricScaleBounds,
  modelMetricPrice,
} from "./costScale.ts";

const paid = (id: string, input: number, output: number, cacheRead?: number): AgentModel => ({
  id,
  name: id,
  pricing: {
    input,
    output,
    ...(cacheRead === undefined ? {} : { cacheRead }),
  },
});

describe("modelMetricPrice & availableCostMetrics", () => {
  it("returns 0 across all metrics for free models", () => {
    const free: AgentModel = { id: "swe-2", name: "SWE-2", free: true };
    expect(availableCostMetrics(free)).toEqual(["input", "cacheRead", "output"]);
    expect(modelMetricPrice(free, "input")).toBe(0);
    expect(modelMetricPrice(free, "cacheRead")).toBe(0);
    expect(modelMetricPrice(free, "output")).toBe(0);
  });

  it("exposes only metrics present on paid models", () => {
    const withCache = paid("opus", 4, 20, 0.2);
    expect(availableCostMetrics(withCache)).toEqual(["input", "cacheRead", "output"]);
    expect(modelMetricPrice(withCache, "cacheRead")).toBe(0.2);

    const noCache = paid("plain", 1, 5);
    expect(availableCostMetrics(noCache)).toEqual(["input", "output"]);
    expect(modelMetricPrice(noCache, "cacheRead")).toBeNull();

    expect(availableCostMetrics({ id: "tier-only", name: "T", pricing: { tier: "high" } })).toEqual(
      [],
    );

    const kiro: AgentModel = {
      id: "claude-sonnet-4.5",
      name: "Claude Sonnet 4.5",
      pricing: { tier: "high", multiplier: 1.3, multiplierUnit: "Credit" },
    };
    expect(availableCostMetrics(kiro)).toEqual(["multiplier"]);
    expect(modelMetricPrice(kiro, "multiplier")).toBe(1.3);

    const goLight: AgentModel = {
      id: "opencode-go/flash",
      name: "Flash",
      allowance: { level: "light", requestsPer5h: 5000 },
      pricing: { tier: "low", input: 0.15, output: 0.6 },
    };
    const goHeavy: AgentModel = {
      id: "opencode-go/heavy",
      name: "Heavy",
      allowance: { level: "heavy", requestsPer5h: 150 },
      pricing: { tier: "medium", input: 1, output: 5 },
    };
    expect(availableCostMetrics(goLight)).toEqual(["allowance"]);
    const goBounds = metricScaleBounds([goLight, goHeavy], "allowance");
    expect(costBarPosition(modelMetricPrice(goLight, "allowance")!, goBounds)).toBeLessThan(
      costBarPosition(modelMetricPrice(goHeavy, "allowance")!, goBounds),
    );
  });
});

describe("metricScaleBounds & costBarPosition", () => {
  it("uses provider range when spread is wide enough, and falls back otherwise", () => {
    const list = [paid("cheap", 0.05, 0.2, 0.01), paid("mid", 4, 20, 0.2), paid("max", 20, 100, 2)];
    expect(metricScaleBounds(list, "input")).toEqual({ min: 0.05, max: 20 });
    expect(metricScaleBounds(list, "output")).toEqual({ min: 0.2, max: 100 });

    // 只有一个模型时与默认锚点合并,不会退化成 0 宽度
    const single = metricScaleBounds([paid("one", 4, 20)], "input");
    expect(single).toEqual({ min: 0.05, max: 20 });
  });

  it("maps prices monotonically on a log scale with free at 0 and paid starting above 0", () => {
    const bounds = { min: 0.05, max: 20 };
    const pFree = costBarPosition(0, bounds);
    const pMin = costBarPosition(0.05, bounds);
    const pMid = costBarPosition(0.5, bounds);
    const pOpus = costBarPosition(4, bounds);
    const pMax = costBarPosition(20, bounds);

    expect(pFree).toBe(0);
    expect(pMin).toBeCloseTo(0.12, 4);
    expect(pMax).toBeCloseTo(1, 4);
    expect(pFree).toBeLessThan(pMin);
    expect(pMin).toBeLessThan(pMid);
    expect(pMid).toBeLessThan(pOpus);
    expect(pOpus).toBeLessThan(pMax);
    // 对数刻度下 $0.5 应落在较均衡的中段(约 0.4 ~ 0.55),而不是线性挤压在 0.025
    expect(pMid).toBeGreaterThan(0.35);
    expect(pMid).toBeLessThan(0.6);
  });
});
