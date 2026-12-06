import { describe, expect, it } from "vite-plus/test";
import { durationSince, formatCompactDuration, pendingIsDue, shellSyncState } from "./devPanel.ts";

describe("dev panel helpers", () => {
  it("formats compact durations", () => {
    expect(formatCompactDuration(0)).toBe("0s");
    expect(formatCompactDuration(42_000)).toBe("42s");
    expect(formatCompactDuration(3 * 60_000 + 7_000)).toBe("3m7s");
    expect(formatCompactDuration(2 * 3_600_000 + 5 * 60_000)).toBe("2h5m");
    expect(formatCompactDuration(27 * 3_600_000)).toBe("1d3h");
  });

  it("never shows negative ages", () => {
    expect(durationSince("2026-01-01T00:00:10.000Z", Date.parse("2026-01-01T00:00:00.000Z"))).toBe(
      "0s",
    );
  });

  it("distinguishes live, subscribing and failed shell sync", () => {
    expect(shellSyncState(true, null)).toBe("live");
    expect(shellSyncState(false, null)).toBe("syncing");
    expect(shellSyncState(false, "boom")).toBe("failed");
  });

  it("does not treat a future retry as a stuck pending effect", () => {
    const effect = {
      type: "thread.cleanup",
      threadId: "thread",
      attemptCount: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      availableAt: "2026-01-01T00:01:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      lastError: null,
    };
    expect(pendingIsDue(effect, Date.parse("2026-01-01T00:00:30.000Z"))).toBe(false);
    expect(pendingIsDue(effect, Date.parse("2026-01-01T00:01:00.000Z"))).toBe(true);
  });
});
