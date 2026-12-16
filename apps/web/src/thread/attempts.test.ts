import type { ShellThread } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { attemptStatus, attemptsOf } from "./attempts.ts";

const entry = (
  id: string,
  createdAt: string,
  overrides: Partial<ShellThread["thread"]> = {},
  status: string | null = null,
): ShellThread =>
  ({
    thread: {
      id,
      projectId: "p",
      title: id,
      createdAt,
      updatedAt: createdAt,
      cwd: "/",
      ...overrides,
    },
    latestRun: status === null ? null : { status },
  }) as unknown as ShellThread;

describe("attemptsOf", () => {
  const threads = [
    entry("c", "2026-01-01T00:00:03Z", { parallelGroup: "g" }),
    entry("a", "2026-01-01T00:00:01Z", { parallelGroup: "g" }),
    entry("b", "2026-01-01T00:00:02Z", { parallelGroup: "g" }),
    entry("other-project", "2026-01-01T00:00:02Z", { parallelGroup: "g", projectId: "q" }),
    entry("other-group", "2026-01-01T00:00:02Z", { parallelGroup: "h" }),
    entry("plain", "2026-01-01T00:00:02Z"),
    entry("lonely", "2026-01-01T00:00:02Z", { parallelGroup: "solo" }),
  ];

  it("lists the siblings of a group in creation order", () => {
    const attempts = attemptsOf(threads, "b");
    expect(attempts.map((a) => [a.entry.thread.id, a.index])).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
  });

  it("is empty for a thread outside a group or alone in it", () => {
    expect(attemptsOf(threads, "plain")).toEqual([]);
    expect(attemptsOf(threads, "lonely")).toEqual([]);
    expect(attemptsOf(threads, "unknown")).toEqual([]);
  });
});

describe("attemptStatus", () => {
  it("tells running, done, failed and not started apart", () => {
    expect(attemptStatus(entry("x", "t"))).toBe("idle");
    expect(attemptStatus(entry("x", "t", {}, "running"))).toBe("running");
    expect(attemptStatus(entry("x", "t", {}, "queued"))).toBe("running");
    expect(attemptStatus(entry("x", "t", {}, "completed"))).toBe("done");
    expect(attemptStatus(entry("x", "t", {}, "failed"))).toBe("failed");
    expect(attemptStatus(entry("x", "t", {}, "interrupted"))).toBe("failed");
  });
});
