import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../persistence/db.ts";
import { createRunMetrics, unionLength } from "./runMetrics.ts";

function setup() {
  const db = openDatabase(":memory:");
  let clock = 1000;
  const metrics = createRunMetrics(db, () => clock);
  const at = (ms: number) => {
    clock = ms;
  };
  const row = (runId: string) =>
    db.prepare("SELECT * FROM run_metrics WHERE run_id = ?").get(runId) as Record<string, unknown>;
  return { db, metrics, at, row };
}

const tool = (runId: string, key: string, status: "running" | "completed"): AdapterEvent => ({
  type: "item.updated",
  runId,
  nativeKey: key,
  item: { type: "tool_call", status, text: key, tool: { kind: "execute", nativeId: key } },
});
const terminal = (runId: string): AdapterEvent => ({
  type: "turn.terminal",
  runId,
  status: "completed",
  error: null,
});
const cost = (amount: number): AdapterEvent => ({
  type: "context.updated",
  used: 1,
  size: 10,
  cost: { amount, currency: "USD" },
});

describe("unionLength", () => {
  it("does not count overlapping time twice and closes open intervals at now", () => {
    expect(
      unionLength(
        [
          { start: 0, end: 10 },
          { start: 5, end: 15 },
          { start: 20, end: null },
        ],
        30,
      ),
    ).toBe(25);
  });
});

describe("run metrics", () => {
  it("splits a turn into first output, model, tool and approval time", () => {
    const { metrics, at, row } = setup();
    metrics.sessionOpened("t", false);
    at(1000);
    metrics.begin("t", "r1", "a");
    at(1500);
    metrics.event("t", {
      type: "item.delta",
      runId: "r1",
      nativeKey: "a:1",
      itemType: "assistant_message",
      text: "x",
    });
    // two tools in parallel: 2000–5000 and 3000–4000
    at(2000);
    metrics.event("t", tool("r1", "t1", "running"));
    at(3000);
    metrics.event("t", tool("r1", "t2", "running"));
    at(4000);
    metrics.event("t", tool("r1", "t2", "completed"));
    metrics.event("t", {
      type: "request.opened",
      runId: "r1",
      nativeKey: "p",
      title: "",
      options: [],
    });
    at(4500);
    metrics.answered("r1");
    at(5000);
    metrics.event("t", tool("r1", "t1", "completed"));
    at(6000);
    metrics.event("t", terminal("r1"));
    expect(row("r1")).toMatchObject({
      thread_id: "t",
      agent_id: "a",
      status: "completed",
      started_at: 1000,
      first_output_ms: 500,
      duration_ms: 5000,
      tool_ms: 2500,
      wait_ms: 500,
      model_ms: 2000,
      tool_calls: 2,
      reported_cost_usd: null,
    });
  });

  it("uses the agent's measured run time for a tool whose card appeared while arguments were generated", () => {
    const { metrics, at, row } = setup();
    metrics.sessionOpened("t", false);
    at(1000);
    metrics.begin("t", "r1", "a");
    // 卡片 2000 就出来了(模型在写参数),工具实际跑了 500ms,9000 结束
    at(2000);
    metrics.event("t", tool("r1", "t1", "running"));
    at(9000);
    const done = tool("r1", "t1", "completed");
    metrics.event(
      "t",
      done.type === "item.updated" ? { ...done, item: { ...done.item, durationMs: 500 } } : done,
    );
    at(10_000);
    metrics.event("t", terminal("r1"));
    expect(row("r1")).toMatchObject({ tool_ms: 500, model_ms: 8500 });
  });

  it("turns the session's cumulative cost into per-turn amounts, including late updates and resets", () => {
    const { metrics, at, row } = setup();
    metrics.sessionOpened("t", false);
    metrics.begin("t", "r1", "a");
    metrics.event("t", cost(0.3));
    at(2000);
    metrics.event("t", terminal("r1"));
    expect(row("r1").reported_cost_usd).toBeCloseTo(0.3);

    metrics.begin("t", "r2", "a");
    metrics.event("t", terminal("r2"));
    // arrives after the turn ended (pi reads its stats afterwards)
    metrics.event("t", cost(0.5));
    expect(row("r2").reported_cost_usd).toBeCloseTo(0.2);

    // the agent restarted and counts from zero again
    metrics.begin("t", "r3", "a");
    metrics.event("t", cost(0.1));
    metrics.event("t", terminal("r3"));
    expect(row("r3").reported_cost_usd).toBeCloseTo(0.1);
  });

  it("does not attribute a resumed session's history to its first turn", () => {
    const { metrics, row } = setup();
    metrics.sessionOpened("t", true);
    metrics.begin("t", "r1", "a");
    metrics.event("t", cost(12));
    metrics.event("t", terminal("r1"));
    expect(row("r1").reported_cost_usd).toBeNull();

    metrics.begin("t", "r2", "a");
    metrics.event("t", cost(12.5));
    metrics.event("t", terminal("r2"));
    expect(row("r2").reported_cost_usd).toBeCloseTo(0.5);
  });

  it("ignores events of other runs and drops turns that never ended", () => {
    const { db, metrics } = setup();
    metrics.begin("t", "lost", "a");
    metrics.begin("t", "r1", "a");
    metrics.event("t", terminal("lost"));
    metrics.event("other", terminal("r1"));
    expect(db.prepare("SELECT COUNT(*) AS n FROM run_metrics").get()).toEqual({ n: 0 });
  });
});
