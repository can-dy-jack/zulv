import type { Run, TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { exportFileName, threadToMarkdown, type ThreadMarkdownLabels } from "./threadMarkdown.ts";

const now = "2026-01-01T00:00:00.000Z";
let ordinal = 0;
const run = (id: string, overrides: Partial<Run> = {}): Run => ({
  id,
  threadId: "t",
  ordinal: (ordinal += 1),
  status: "completed",
  userItemId: `u-${id}`,
  stopRequested: false,
  startedAt: now,
  completedAt: now,
  error: null,
  ...overrides,
});
const item = (
  runId: string,
  type: TurnItem["type"],
  text: string,
  overrides: Partial<TurnItem> = {},
): TurnItem => ({
  id: `i${(ordinal += 1)}`,
  threadId: "t",
  runId,
  ordinal,
  type,
  status: "completed",
  text,
  tool: null,
  updatedAt: now,
  ...overrides,
});

const labels: ThreadMarkdownLabels = {
  user: "User",
  assistant: "Assistant",
  interrupted: "Stopped",
  failed: "Failed",
  attachment: (name, image) => `[${image ? "Image" : "File"}: ${name}]`,
};
const render = (runs: Run[], items: TurnItem[]) =>
  threadToMarkdown({ title: "Fix  bug", subtitle: "zulv", runs, items, labels });

describe("threadToMarkdown", () => {
  it("writes the title, subtitle and alternating messages", () => {
    const r = run("r1");
    expect(
      render([r], [item("r1", "user_message", "hi"), item("r1", "assistant_message", "yo")]),
    ).toBe("# Fix bug\n\n> zulv\n\n## User\n\nhi\n\n## Assistant\n\nyo\n");
  });

  it("keeps only the last reply of a completed run and skips work items", () => {
    const r = run("r1");
    const out = render(
      [r],
      [
        item("r1", "user_message", "q"),
        item("r1", "reasoning", "thinking"),
        item("r1", "assistant_message", "let me look"),
        item("r1", "tool_call", "Read a.ts", { tool: { kind: "read", nativeId: "1" } }),
        item("r1", "assistant_message", "answer"),
      ],
    )!;
    expect(out).toContain("answer");
    expect(out).not.toContain("let me look");
    expect(out).not.toContain("thinking");
    expect(out).not.toContain("Read a.ts");
  });

  it("keeps every reply and notes the status of stopped and failed runs", () => {
    const stopped = run("r1", { status: "interrupted" });
    const failed = run("r2", { status: "failed", error: "boom" });
    const out = render(
      [stopped, failed],
      [
        item("r1", "user_message", "a"),
        item("r1", "assistant_message", "part 1"),
        item("r1", "assistant_message", "part 2"),
        item("r2", "user_message", "b"),
      ],
    )!;
    expect(out).toContain("part 1\n\npart 2\n\n> Stopped");
    expect(out).toContain("> Failed: boom");
  });

  it("skips compaction runs and lists attachments", () => {
    const compact = run("c", { kind: "compact" });
    const r = run("r1");
    const out = render(
      [compact, r],
      [
        item("c", "compaction", "summary text"),
        item("r1", "user_message", "look", {
          attachments: [
            { id: "a", name: "shot.png", mimeType: "image/png", size: 1 },
            { id: "b", name: "spec.pdf", mimeType: "application/pdf", size: 2 },
          ],
        }),
      ],
    )!;
    expect(out).not.toContain("summary text");
    expect(out).toContain("look\n\n[Image: shot.png]\n\n[File: spec.pdf]");
  });

  it("closes an unterminated code fence", () => {
    const r = run("r1");
    const out = render([r], [item("r1", "assistant_message", "```ts\nconst a = 1")])!;
    expect(out).toContain("```ts\nconst a = 1\n```\n");
  });

  it("returns null when there is nothing to export", () => {
    expect(render([], [])).toBeNull();
    const r = run("r1");
    expect(render([r], [item("r1", "reasoning", "x")])).toBeNull();
  });
  it("writes the proposed plan and the last checklist before the reply", () => {
    const r = run("rp");
    const out = render(
      [r],
      [
        item("rp", "user_message", "plan it"),
        item("rp", "plan", "old", {
          plan: { entries: [{ content: "old", priority: "low", status: "pending" }] },
        }),
        item("rp", "tool_call", "Ready?", { proposedPlan: "1. Do it" }),
        item("rp", "plan", "a\nb", {
          plan: {
            entries: [
              { content: "a", priority: "high", status: "completed" },
              { content: "b  c", priority: "low", status: "pending" },
            ],
          },
        }),
        item("rp", "assistant_message", "done"),
      ],
    );
    expect(out).toContain("## Assistant\n\n1. Do it\n\n- [x] a\n- [ ] b c\n\ndone\n");
  });
});

describe("exportFileName", () => {
  it("strips illegal characters and falls back when empty", () => {
    expect(exportFileName('a/b:c*"d"', "chat")).toBe("a b c d.md");
    expect(exportFileName("  ", "chat")).toBe("chat.md");
    expect(exportFileName("..hidden", "chat")).toBe("hidden.md");
  });
});
