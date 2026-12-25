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

  it("shows the remaining balance instead of 0% once the window is used up", () => {
    const credits = { hasCredits: true, unlimited: false, balance: "10475" };
    expect(quotaSummary(snapshot({ primary: win(100), credits }))).toEqual({
      kind: "balance",
      balance: "10475",
      level: "warn",
      windowExhausted: true,
    });
    expect(quotaSummary(snapshot({ primary: win(40, { limited: true }), credits }))?.kind).toBe(
      "balance",
    );
  });

  it("keeps 0% when the balance is empty too", () => {
    for (const balance of ["0", "$0.00", "¥0.00 / $0.00"]) {
      expect(
        quotaSummary(
          snapshot({ primary: win(100), credits: { hasCredits: true, unlimited: false, balance } }),
        ),
      ).toMatchObject({ kind: "remaining", percent: 0 });
    }
  });

  it("keeps the percentage while the window still has room", () => {
    expect(
      quotaSummary(
        snapshot({
          primary: win(99.4),
          credits: { hasCredits: true, unlimited: false, balance: "500" },
        }),
      ),
    ).toMatchObject({ kind: "remaining", percent: 1 });
  });

  it("adds up the bonus pools once the plan is used up and ignores them as limits", () => {
    const pool = (usedAmount: number, limit: number) =>
      win((usedAmount / limit) * 100, { used: usedAmount, limit, bonus: true });
    const kiro = snapshot({
      primary: win(100, { used: 574, limit: 574 }),
      extra: [pool(662.5, 10_000), pool(0, 500)],
    });
    expect(quotaSummary(kiro)).toEqual({
      kind: "balance",
      balance: "9837.5",
      level: "warn",
      windowExhausted: true,
    });
    expect(
      quotaSummary(snapshot({ primary: win(30, { used: 30, limit: 100 }), extra: [pool(0, 500)] })),
    ).toMatchObject({ kind: "remaining", percent: 70 });
    expect(quotaSummary(snapshot({ extra: [pool(100, 500)] }))).toEqual({
      kind: "balance",
      balance: "400",
      level: "normal",
    });
    expect(quotaSummary(snapshot({ primary: win(100), extra: [pool(500, 500)] }))).toMatchObject({
      kind: "remaining",
      percent: 0,
    });
  });

  it("has no summary without data or when the lookup did not succeed", () => {
    expect(quotaSummary(null)).toBeNull();
    expect(quotaSummary(snapshot())).toBeNull();
    expect(quotaSummary(snapshot({ status: "error", primary: win(10) }))).toBeNull();
    expect(quotaSummary(snapshot({ status: "unauthenticated" }))).toBeNull();
  });
});
