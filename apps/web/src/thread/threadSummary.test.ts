import type { Run, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  currentPlan,
  detailsPlacement,
  fitsBeside,
  formatElapsed,
  hasDetails,
  MAX_SUBAGENTS,
  subagentsOf,
  summarySegments,
} from "./threadSummary.ts";

const run = (id: string, ordinal: number, overrides: Partial<Run> = {}): Run =>
  ({ id, ordinal, status: "completed", ...overrides }) as Run;

const item = (id: string, runId: string, overrides: Partial<TurnItem> = {}): TurnItem =>
  ({
    id,
    threadId: "t",
    runId,
    ordinal: 1,
    type: "tool_call",
    status: "completed",
    text: id,
    tool: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  }) as TurnItem;

const plan = (
  id: string,
  runId: string,
  statuses: Array<"pending" | "in_progress" | "completed">,
) =>
  item(id, runId, {
    type: "plan",
    plan: {
      entries: statuses.map((status, index) => ({
        content: `step ${index}`,
        priority: "medium",
        status,
      })),
    },
  });

describe("currentPlan", () => {
  it("takes the last plan and counts what is done", () => {
    const result = currentPlan(
      [plan("p1", "r1", ["pending"]), plan("p2", "r1", ["completed", "in_progress", "pending"])],
      [run("r1", 1)],
    );
    expect(result).toMatchObject({ runId: "r1", done: 1 });
    expect(result?.entries).toHaveLength(3);
  });

  it("hides a finished plan of an older turn but keeps one of the latest turn", () => {
    const items = [plan("p1", "r1", ["completed", "completed"])];
    expect(currentPlan(items, [run("r1", 1), run("r2", 2)])).toBeNull();
    expect(
      currentPlan(items, [run("r1", 1), run("r2", 2, { status: "cancelled" })]),
    ).not.toBeNull();
    expect(currentPlan(items, [run("r1", 1), run("c", 2, { kind: "compact" })])).not.toBeNull();
  });

  it("is null without a plan or with an empty one", () => {
    expect(currentPlan([], [])).toBeNull();
    expect(currentPlan([plan("p", "r1", [])], [run("r1", 1)])).toBeNull();
  });
});

describe("subagentsOf", () => {
  const launch = (id: string, status: TurnItem["status"] = "completed") =>
    item(id, "r1", {
      status,
      text: `task ${id}`,
      tool: { kind: "think", nativeId: id, subagent: true },
    });
  const child = (id: string, parentId: string) =>
    item(id, "r1", { text: `child ${id}`, tool: { kind: "read", nativeId: id, parentId } });

  it("counts each subagent's own calls and shows the latest one", () => {
    expect(subagentsOf([launch("a"), child("c1", "a"), child("c2", "a"), launch("b")])).toEqual([
      { id: "b", runId: "r1", title: "task b", status: "completed", actions: 0, current: null },
      {
        id: "a",
        runId: "r1",
        title: "task a",
        status: "completed",
        actions: 2,
        current: "child c2",
      },
    ]);
  });

  it("does not mix up calls of different turns that reuse an id", () => {
    const other = item("a2", "r2", {
      text: "task again",
      tool: { kind: "think", nativeId: "a", subagent: true },
    });
    const result = subagentsOf([launch("a"), child("c1", "a"), other]);
    expect(result.map((entry) => [entry.id, entry.actions])).toEqual([
      ["a2", 0],
      ["a", 1],
    ]);
  });

  it("puts running ones first and keeps at most a few", () => {
    const items = [
      launch("run", "running"),
      ...Array.from({ length: 8 }, (_, i) => launch(`d${i}`)),
    ];
    const result = subagentsOf(items);
    expect(result).toHaveLength(MAX_SUBAGENTS);
    expect(result[0]?.id).toBe("run");
    expect(result[1]?.id).toBe("d7");
  });
});

describe("summary", () => {
  const empty = {
    branch: null,
    plan: null,
    subagents: 0,
    subagentsRunning: 0,
    background: 0,
    usage: false,
    contextPercent: null,
  };

  it("lists only the parts that have something", () => {
    expect(summarySegments(empty)).toEqual([]);
    expect(hasDetails(empty)).toBe(false);
    const counts = {
      branch: "main",
      plan: { done: 3, total: 7 },
      subagents: 2,
      subagentsRunning: 1,
      background: 4,
      usage: true,
      contextPercent: 42,
    };
    expect(summarySegments(counts).map((segment) => segment.kind)).toEqual([
      "usage",
      "branch",
      "plan",
      "subagents",
      "background",
    ]);
    expect(hasDetails({ ...empty, subagents: 1 })).toBe(true);
    expect(hasDetails({ ...empty, usage: true })).toBe(true);
    expect(summarySegments({ ...empty, subagents: 2 })).toEqual([]);
  });
});

describe("formatElapsed", () => {
  it("picks a coarse unit", () => {
    expect(formatElapsed(8)).toBe("8s");
    expect(formatElapsed(185)).toBe("3m");
    expect(formatElapsed(3900)).toBe("1h 05m");
    expect(formatElapsed(2 * 86400 + 3 * 3600)).toBe("2d 3h");
  });
});

describe("detailsPlacement", () => {
  it("floats while the gutters have room, then falls back to pushing the content", () => {
    expect(detailsPlacement(1344, "float")).toBe("float");
    expect(detailsPlacement(1343, "float")).toBe("push");
    expect(detailsPlacement(1056, "float")).toBe("push");
    expect(detailsPlacement(1055, "float")).toBeNull();
  });

  it("always pushes when asked to", () => {
    expect(detailsPlacement(1600, "push")).toBe("push");
    expect(detailsPlacement(1056, "push")).toBe("push");
    expect(detailsPlacement(1055, "push")).toBeNull();
  });
});

describe("fitsBeside", () => {
  it("needs room for the card on both sides of the column", () => {
    expect(fitsBeside(1344)).toBe(true);
    expect(fitsBeside(1343)).toBe(false);
  });
});
