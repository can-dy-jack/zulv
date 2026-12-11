import type { Run, RunDigest, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  extendDown,
  extendUp,
  initialWindow,
  resolveWindow,
  windowContents,
  windowFor,
  windowRuns,
  type WindowRun,
} from "./timelineWindow.ts";

const now = "2026-01-01T00:00:00.000Z";
const run = (index: number, overrides: Partial<Run> = {}): Run => ({
  id: `r${index}`,
  threadId: "t",
  ordinal: index,
  status: "completed",
  userItemId: `u${index}`,
  stopRequested: false,
  startedAt: now,
  completedAt: now,
  error: null,
  ...overrides,
});
const item = (runId: string, text: string): TurnItem => ({
  id: `${runId}-${text.length}`,
  threadId: "t",
  runId,
  ordinal: 1,
  type: "assistant_message",
  status: "completed",
  text,
  tool: null,
  updatedAt: now,
});

/** n 个已加载的 run,每个挂起来约 `size` 字。 */
const list = (
  n: number,
  size = 1000,
  overrides: (index: number) => Partial<WindowRun> = () => ({}),
) =>
  Array.from({ length: n }, (_, index): WindowRun => ({
    id: `r${index + 1}`,
    size,
    loaded: true,
    startsTurn: true,
    ...overrides(index + 1),
  }));

describe("windowRuns", () => {
  it("按 run 顺序列出有条目的 run:已加载的按正文估大小,olderRuns 的标成没加载,没条目的跳过", () => {
    const digests: RunDigest[] = [{ runId: "r1", lead: null, reply: "" }];
    const result = windowRuns(
      [run(1), run(2, { kind: "compact" }), run(3), run(4, { status: "queued" })],
      [item("r2", "x".repeat(100)), item("r3", "y".repeat(10)), item("r3", "z".repeat(20))],
      digests,
    );
    expect(result).toEqual([
      { id: "r1", size: 4000, loaded: false, startsTurn: true },
      { id: "r2", size: 300, loaded: true, startsTurn: false },
      { id: "r3", size: 430, loaded: true, startsTurn: true },
    ]);
  });
});

describe("initialWindow", () => {
  it("贴着末尾,挂最后一批(按字数或个数),至少两个 run", () => {
    expect(initialWindow([])).toBeNull();
    expect(initialWindow(list(30))).toEqual({ lo: "r21", hi: null });
    expect(initialWindow(list(30, 15_000))).toEqual({ lo: "r28", hi: null });
    expect(initialWindow(list(30, 100_000))).toEqual({ lo: "r29", hi: null });
    expect(initialWindow(list(3))).toEqual({ lo: "r1", hi: null });
  });

  it("顶边不停在压缩 run 上", () => {
    const runs = list(30, 1000, (index) => ({ startsTurn: index !== 21 && index !== 20 }));
    expect(initialWindow(runs)).toEqual({ lo: "r19", hi: null });
  });
});

describe("resolveWindow", () => {
  it("lo 没了退回初始窗口,hi 没了当作贴着末尾", () => {
    const runs = list(30);
    expect(resolveWindow({ lo: "gone", hi: null }, runs)?.window).toEqual({ lo: "r21", hi: null });
    expect(resolveWindow({ lo: "r5", hi: "gone" }, runs)).toMatchObject({
      start: 4,
      end: 29,
      window: { lo: "r5", hi: null },
    });
    expect(resolveWindow({ lo: "r5", hi: "r30" }, runs)?.window).toEqual({ lo: "r5", hi: null });
  });
});

describe("extendUp / extendDown", () => {
  it("往上一批一批扩,到顶不动", () => {
    const runs = list(30);
    expect(extendUp({ lo: "r21", hi: null }, runs)).toEqual({ lo: "r11", hi: null });
    expect(extendUp({ lo: "r5", hi: "r9" }, runs)).toEqual({ lo: "r1", hi: "r9" });
    const top = { lo: "r1", hi: null };
    expect(extendUp(top, runs)).toBe(top);
  });

  it("脱离末尾时往下扩,扩到最后一个 run 就恢复贴着末尾", () => {
    const runs = list(30);
    expect(extendDown({ lo: "r3", hi: "r6" }, runs)).toEqual({ lo: "r3", hi: "r16" });
    expect(extendDown({ lo: "r3", hi: "r25" }, runs)).toEqual({ lo: "r3", hi: null });
    const attached = { lo: "r3", hi: null };
    expect(extendDown(attached, runs)).toBe(attached);
  });
});

describe("windowFor", () => {
  it("目标已经在窗口里:不变", () => {
    expect(windowFor({ lo: "r21", hi: null }, list(30), "r25")).toEqual({ lo: "r21", hi: null });
  });

  it("目标在窗口上方一批以内:往上扩到它,仍贴着末尾", () => {
    expect(windowFor({ lo: "r21", hi: null }, list(30), "r12")).toEqual({ lo: "r11", hi: null });
  });

  it("目标很远:换成它前后几个 run,脱离末尾", () => {
    expect(windowFor({ lo: "r21", hi: null }, list(30), "r3")).toEqual({ lo: "r1", hi: "r6" });
    expect(windowFor({ lo: "r21", hi: null }, list(30), "r1")).toEqual({ lo: "r1", hi: "r4" });
    expect(windowFor({ lo: "r1", hi: "r4" }, list(30), "r29")).toEqual({ lo: "r27", hi: null });
  });

  it("不认识的 run:不变", () => {
    const window = { lo: "r21", hi: null };
    expect(windowFor(window, list(30), "nope")).toBe(window);
  });
});

describe("windowContents", () => {
  it("窗口里的 run 和其中没加载的", () => {
    const runs = list(5, 1000, (index) => ({ loaded: index > 2 }));
    expect(windowContents({ lo: "r2", hi: "r4" }, runs)).toEqual({
      runIds: new Set(["r2", "r3", "r4"]),
      missing: ["r2"],
    });
    expect(windowContents(null, [])).toEqual({ runIds: new Set(), missing: [] });
  });
});
