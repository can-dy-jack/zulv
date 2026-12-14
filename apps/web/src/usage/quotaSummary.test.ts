import type { AgentQuotaSnapshot, QuotaWindow } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { barLevel, quotaSummary } from "./quotaSummary.ts";

const win = (usedPercent: number, patch: Partial<QuotaWindow> = {}): QuotaWindow => ({
  usedPercent,
  windowDurationMins: null,
  resetsAt: null,
  ...patch,
});
const snapshot = (patch: Partial<AgentQuotaSnapshot> = {}): AgentQuotaSnapshot => ({
  agentId: "a",
  provider: "a",
  status: "ok",
  accountType: "subscription",
  checkedAt: 0,
  ...patch,
});

describe("barLevel", () => {
  it("warns from 80% and goes high from 95%", () => {
    expect([barLevel(79), barLevel(80), barLevel(94), barLevel(95)]).toEqual([
      "normal",
      "warn",
      "warn",
      "high",
    ]);
  });
});

describe("quotaSummary", () => {
  it("shows what is left in the most used of the primary and secondary windows", () => {
    expect(quotaSummary(snapshot({ primary: win(30), secondary: win(85) }))).toEqual({
      kind: "remaining",
      percent: 15,
      level: "warn",
    });
  });

  it("falls back to the other windows when there is no primary or secondary", () => {
    expect(quotaSummary(snapshot({ extra: [win(10), win(40)] }))).toMatchObject({
      kind: "remaining",
      percent: 60,
    });
  });

  it("marks a limited window as high even below 95% used", () => {
    expect(quotaSummary(snapshot({ primary: win(50, { limited: true }) }))?.level).toBe("high");
  });

  it("uses the balance when there are no windows", () => {
    expect(
      quotaSummary(
        snapshot({ credits: { hasCredits: true, unlimited: false, balance: "9.85 credits" } }),
      ),
    ).toEqual({ kind: "balance", balance: "9.85 credits", level: "normal" });
  });

  it("has no summary without data or when the lookup did not succeed", () => {
    expect(quotaSummary(null)).toBeNull();
    expect(quotaSummary(snapshot())).toBeNull();
    expect(quotaSummary(snapshot({ status: "error", primary: win(10) }))).toBeNull();
    expect(quotaSummary(snapshot({ status: "unauthenticated" }))).toBeNull();
  });
});
