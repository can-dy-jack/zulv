import type { Run } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { parseCompactCommand } from "./compactCommand.ts";
import { compactState, contextLevel, contextPercent } from "./contextUsage.ts";

const run = (overrides: Partial<Run>): Run => ({
  id: "r",
  threadId: "t",
  ordinal: 1,
  status: "completed",
  userItemId: "i",
  stopRequested: false,
  startedAt: null,
  completedAt: null,
  error: null,
  ...overrides,
});

describe("context meter", () => {
  it("computes the used share and its level", () => {
    expect(contextPercent({ used: 53_000, size: 200_000 })).toBe(27);
    expect(contextPercent({ used: 300_000, size: 200_000 })).toBe(100);
    expect(contextPercent({ used: 1, size: null })).toBeNull();
    expect(contextPercent(undefined)).toBeNull();
    expect([null, 79, 80, 89, 90].map(contextLevel)).toEqual([
      "ok",
      "ok",
      "warn",
      "warn",
      "danger",
    ]);
  });

  it("tells whether a compaction can start, must queue, is already pending, or has nothing to do", () => {
    expect(compactState([])).toBe("empty");
    expect(compactState([run({ kind: "compact" })])).toBe("empty");
    expect(compactState([run({})])).toBe("ready");
    expect(compactState([run({}), run({ id: "b", status: "running" })])).toBe("queue");
    expect(compactState([run({}), run({ id: "c", status: "queued", kind: "compact" })])).toBe(
      "pending",
    );
  });
});

describe("/compact", () => {
  it("is recognized with or without instructions, and nothing else is", () => {
    expect(parseCompactCommand("/compact")).toBe("");
    expect(parseCompactCommand("  /COMPACT  keep the file list \n and tests")).toBe(
      "keep the file list \n and tests",
    );
    expect(parseCompactCommand("/compacted")).toBeNull();
    expect(parseCompactCommand("please /compact")).toBeNull();
  });
});
