import type { QuotaWindow } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  formatTrayAmountPair,
  formatTrayCountdown,
  formatTrayPlan,
  formatTrayWindowDetail,
  formatTrayWindowLabel,
  trayWindowRemaining,
  trayWindowTone,
} from "./trayFormat.ts";

const FALLBACKS = {
  plan: "套餐",
  addon: "附加包",
  budget: "预算",
  onDemand: "按需",
  quota: "额度",
};

const win = (patch: Partial<QuotaWindow> = {}): QuotaWindow => ({
  usedPercent: 0,
  windowDurationMins: null,
  resetsAt: null,
  ...patch,
});

describe("trayFormat", () => {
  it("normalizes plan labels and strips redundant agent prefixes", () => {
    expect(formatTrayPlan(null, "Codex")).toBeNull();
    expect(formatTrayPlan("plus", "Codex")).toBe("Plus");
    expect(formatTrayPlan("AI Ultra", "Antigravity")).toBe("AI Ultra");
    expect(formatTrayPlan("Kilo Pro", "Kilo")).toBe("Pro");
    expect(formatTrayPlan("Kimi For Coding", "Kimi")).toBe("Coding");
    expect(formatTrayPlan("api", "Vibe")).toBe("API");
  });

  it("produces concise window labels", () => {
    expect(formatTrayWindowLabel(win({ windowDurationMins: 300 }), FALLBACKS)).toBe("5h");
    expect(formatTrayWindowLabel(win({ windowDurationMins: 10_080 }), FALLBACKS)).toBe("7d");
    expect(formatTrayWindowLabel(win({ windowDurationMins: 43_200 }), FALLBACKS)).toBe("30d");
    expect(formatTrayWindowLabel(win({ id: "antigravityGeminiRolling" }), FALLBACKS)).toBe(
      "Gemini · 5h",
    );
    expect(formatTrayWindowLabel(win({ id: "antigravityThirdPartyWeekly" }), FALLBACKS)).toBe(
      "Claude · 7d",
    );
    expect(formatTrayWindowLabel(win({ id: "copilotPremium" }), FALLBACKS)).toBe("Premium");
    expect(formatTrayWindowLabel(win({ id: "kimiFiveHour" }), FALLBACKS)).toBe("5h");
  });

  it("formats compact reset countdowns", () => {
    const now = 1_800_000_000_000;
    expect(formatTrayCountdown(1_800_000_000 - 10, now)).toBe("");
    expect(formatTrayCountdown(1_800_000_000 + 57 * 60, now)).toBe("57m");
    expect(formatTrayCountdown(1_800_000_000 + 68 * 60, now)).toBe("1h 8m");
    expect(formatTrayCountdown(1_800_000_000 + (2 * 1440 + 14 * 60) * 60, now)).toBe("2d 14h");
  });

  it("formats compact remaining/limit pairs", () => {
    expect(formatTrayAmountPair(0, 20_000)).toBe("20k/20k");
    expect(formatTrayAmountPair(500, 20_000)).toBe("19.5k/20k");
    expect(formatTrayAmountPair(3, 300)).toBe("297/300");
    expect(formatTrayAmountPair(5.5, 30, "usd")).toBe("$24.5/$30");
  });

  it("prefers amount pair over countdown when limit is present", () => {
    const now = 1_800_000_000_000;
    expect(
      formatTrayWindowDetail(
        win({ used: 0, limit: 20_000, resetsAt: 1_800_000_000 + 86_400 }),
        now,
      ),
    ).toBe("20k/20k");
    expect(formatTrayWindowDetail(win({ resetsAt: 1_800_000_000 + 131 * 60 }), now)).toBe("2h 11m");
  });

  it("computes remaining percentage and low/warn tones", () => {
    expect(trayWindowRemaining(win({ usedPercent: 7 }))).toBe(93);
    expect(trayWindowTone(win({ usedPercent: 7 }))).toBe("normal");
    expect(trayWindowTone(win({ usedPercent: 85 }))).toBe("warn");
    expect(trayWindowTone(win({ usedPercent: 91 }))).toBe("low");
    expect(trayWindowTone(win({ usedPercent: 20, limited: true }))).toBe("low");
  });
});
