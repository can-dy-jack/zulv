import { describe, expect, it } from "vite-plus/test";
import {
  parseExtProgress,
  parseFxRecovery,
  parseOpencodeRetry,
  parseVibeRetrying,
} from "./acpExtNotifications.ts";

describe("parseOpencodeRetry", () => {
  const now = Date.parse("2026-12-21T12:00:00.000Z");

  it("reads a scheduled retry and its wait", () => {
    expect(
      parseOpencodeRetry(
        {
          "opencode/retry": {
            attempt: 2,
            nextRetryAt: "2026-12-21T12:00:04.000Z",
            error: { type: "provider.rate-limit", message: " Rate limited " },
          },
        },
        now,
      ),
    ).toEqual({ attempt: 2, delayMs: 4000, error: "Rate limited" });
    expect(parseOpencodeRetry({ "opencode/retry": { error: "boom" } }, now)).toEqual({
      attempt: 1,
      error: "boom",
    });
  });

  it("is null when the retry starts and undefined when the update says nothing about it", () => {
    expect(parseOpencodeRetry({ "opencode/retry": null }, now)).toBeNull();
    expect(parseOpencodeRetry({ codex: {} }, now)).toBeUndefined();
    expect(parseOpencodeRetry(undefined, now)).toBeUndefined();
  });

  it("ignores a child session's retry", () => {
    expect(
      parseOpencodeRetry(
        { "opencode/retry": { attempt: 1 }, "opencode/child-session": { id: "ses_c" } },
        now,
      ),
    ).toBeUndefined();
  });
});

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

describe("parseVibeRetrying", () => {
  it("reads the category and detail of a _session/retrying notification", () => {
    expect(
      parseVibeRetrying(
        "_session/retrying",
        { sessionId: "s", category: "rate_limited", detail: " Rate limited " },
        "s",
      ),
    ).toEqual({ category: "rate_limited", detail: "Rate limited" });
    expect(
      parseVibeRetrying("_session/retrying", { sessionId: "s", category: "timed_out" }, "s"),
    ).toEqual({ category: "timed_out", detail: "" });
  });

  it("falls back to unknown when the category is missing or not a string", () => {
    expect(parseVibeRetrying("_session/retrying", { sessionId: "s", detail: "boom" }, "s")).toEqual(
      { category: "unknown", detail: "boom" },
    );
    expect(parseVibeRetrying("_session/retrying", { sessionId: "s", category: 42 }, "s")).toEqual({
      category: "unknown",
      detail: "",
    });
  });

  it("ignores other methods, sessions and malformed params", () => {
    expect(
      parseVibeRetrying("_omp/retry/start", { sessionId: "s", category: "rate_limited" }, "s"),
    ).toBeNull();
    expect(
      parseVibeRetrying("_session/retrying", { sessionId: "other", category: "rate_limited" }, "s"),
    ).toBeNull();
    expect(parseVibeRetrying("_session/retrying", null, "s")).toBeNull();
    expect(parseVibeRetrying("_session/retrying", "nope", "s")).toBeNull();
  });
});

describe("parseFxRecovery", () => {
  it("reads a waiting recovery with the countdown parsed out of the message", () => {
    expect(
      parseFxRecovery({
        fx: {
          modelResponseRecovery: {
            state: "waiting",
            attempt: 35,
            cause: "offline",
            message: "Offline · retrying in 3s (try 36)",
          },
        },
      }),
    ).toEqual({ state: "waiting", attempt: 35, cause: "offline", delayMs: 3000 });
  });

  it("reads a retrying recovery without a countdown", () => {
    expect(
      parseFxRecovery({
        fx: {
          modelResponseRecovery: {
            state: "retrying",
            attempt: 2,
            cause: "rate_limited",
            message: "Rate limited · retrying (try 3)",
          },
        },
      }),
    ).toEqual({ state: "retrying", attempt: 2, cause: "rate_limited" });
  });

  it("falls back when fields are missing or the countdown is unparseable", () => {
    expect(parseFxRecovery({ fx: { modelResponseRecovery: { state: "waiting" } } })).toEqual({
      state: "waiting",
      attempt: 1,
      cause: "unknown",
    });
    expect(
      parseFxRecovery({
        fx: { modelResponseRecovery: { state: "waiting", attempt: 0, cause: 42 } },
      }),
    ).toEqual({ state: "waiting", attempt: 1, cause: "unknown" });
  });

  it("ignores updates that say nothing about fx recovery", () => {
    expect(parseFxRecovery(undefined)).toBeNull();
    expect(parseFxRecovery({ codex: {} })).toBeNull();
    expect(parseFxRecovery({ fx: {} })).toBeNull();
    expect(parseFxRecovery({ fx: { modelResponseRecovery: { state: "done" } } })).toBeNull();
    expect(parseFxRecovery({ fx: { modelResponseRecovery: "nope" } })).toBeNull();
  });
});
