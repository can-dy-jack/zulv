import { describe, expect, it } from "vite-plus/test";
import { parseExtProgress } from "./acpExtNotifications.ts";

describe("parseExtProgress", () => {
  it("reads omp's retry notifications", () => {
    expect(
      parseExtProgress(
        "_omp/retry/start",
        { sessionId: "s", attempt: 2, maxAttempts: 5, delayMs: 4000, errorMessage: " 429 " },
        "s",
      ),
    ).toEqual({ kind: "retry.start", attempt: 2, maxAttempts: 5, delayMs: 4000, error: "429" });
    expect(parseExtProgress("_omp/retry/start", { sessionId: "s" }, "s")).toEqual({
      kind: "retry.start",
      attempt: 1,
      error: "Unknown error",
    });
    expect(
      parseExtProgress(
        "_omp/retry/end",
        { sessionId: "s", attempt: 3, success: false, finalError: "overloaded" },
        "s",
      ),
    ).toEqual({ kind: "retry.end", attempt: 3, success: false, finalError: "overloaded" });
  });

  it("reads omp's compaction notifications", () => {
    const end = (params: Record<string, unknown>) =>
      parseExtProgress("_omp/compaction/end", { sessionId: "s", ...params }, "s");
    expect(
      parseExtProgress("_omp/compaction/start", { sessionId: "s", reason: "threshold" }, "s"),
    ).toEqual({ kind: "compaction.start" });
    expect(end({ aborted: false, willRetry: false, tokensBefore: 90_000 })).toEqual({
      kind: "compaction.end",
      status: "completed",
      tokensBefore: 90_000,
    });
    expect(end({ aborted: true })).toMatchObject({ status: "cancelled" });
    expect(end({ aborted: false, skipped: true })).toMatchObject({ status: "cancelled" });
    expect(end({ aborted: false, errorMessage: "boom" })).toEqual({
      kind: "compaction.end",
      status: "failed",
      error: "boom",
    });
  });

  it("ignores other sessions and unknown methods", () => {
    expect(parseExtProgress("_omp/retry/start", { sessionId: "other" }, "s")).toBeNull();
    expect(parseExtProgress("_omp/retry/start", null, "s")).toBeNull();
    expect(parseExtProgress("_omp/usage", { sessionId: "s" }, "s")).toBeNull();
  });
});
