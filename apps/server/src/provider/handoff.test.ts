import type { TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { compactPrompt, renderHandoff, withHandoff } from "./handoff.ts";

const item = (runId: string, type: TurnItem["type"], text: string, ordinal: number): TurnItem => ({
  id: `${runId}-${ordinal}`,
  threadId: "t",
  runId,
  ordinal,
  type,
  status: "completed",
  text,
  tool: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
});

describe("context handoff", () => {
  it("keeps only what the user and the agent said, without the current run", () => {
    const context = renderHandoff(
      [
        item("r1", "user_message", "fix the bug", 1),
        item("r1", "reasoning", "thinking", 2),
        item("r1", "tool_call", "edit a.ts", 3),
        item("r1", "assistant_message", "done", 4),
        item("r1", "notice", "resumed", 5),
        item("r2", "user_message", "now the tests", 6),
      ],
      "r2",
    );
    expect(context).toMatch(/^Context handoff/);
    expect(context).toContain("User: fix the bug\n\nAssistant: done");
    expect(context).not.toContain("thinking");
    expect(context).not.toContain("now the tests");
    expect(withHandoff("ctx", "hi")).toBe("ctx\n\nUser message:\nhi");
  });

  it("words the delta handoff as what the resumed session missed", () => {
    const context = renderHandoff(
      [item("r2", "user_message", "only this", 1)],
      "r3",
      undefined,
      "delta",
    );
    expect(context).toMatch(/^Context handoff: since your last turn/);
    expect(context).toContain("User: only this");
  });

  it("returns null with nothing to hand over, and keeps the most recent messages within the budget", () => {
    expect(renderHandoff([item("r1", "user_message", "only now", 1)], "r1")).toBeNull();
    const items = [1, 2, 3, 4].map((n) =>
      item(`r${n}`, "user_message", `message ${n} ${"x".repeat(40)}`, n),
    );
    const context = renderHandoff(items, "r9", 130)!;
    expect(context).toContain("(2 earlier messages omitted.)");
    expect(context).toContain("message 3");
    expect(context).toContain("message 4");
    expect(context).not.toContain("message 2");
  });

  it("starts from the latest compaction summary instead of the turns before it", () => {
    const context = renderHandoff(
      [
        item("r1", "user_message", "old question", 1),
        item("r1", "assistant_message", "old answer", 2),
        item("r2", "compaction", "", 3),
        item("r3", "compaction", "## Goal\nShip it", 4),
        item("r4", "user_message", "newer question", 5),
        item("r5", "user_message", "current", 6),
      ],
      "r5",
    );
    expect(context).toContain("Summary of the earlier conversation:\n## Goal\nShip it");
    expect(context).toContain("User: newer question");
    expect(context).not.toContain("old question");
    expect(context).not.toContain("current");
    // 只有摘要、之后还没有对话也照样交接
    expect(renderHandoff([item("r3", "compaction", "S", 1)], "r4")).toContain("S");
  });

  it("asks for a summary only, with the user's instructions when given", () => {
    expect(compactPrompt(undefined)).toMatch(/^Context compaction/);
    expect(compactPrompt(undefined)).not.toContain("instructions from the user");
    expect(compactPrompt(" keep the API list ")).toContain(
      "Also follow these instructions from the user: keep the API list",
    );
  });
});
