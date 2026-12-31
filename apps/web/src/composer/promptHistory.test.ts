import { RUN_DIGEST_LEAD_MAX, type Run, type RunDigest, type TurnItem } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { cutRunIds, promptHistory, stepPromptHistory } from "./promptHistory.ts";

const item = (id: string, text: string, type: TurnItem["type"] = "user_message"): TurnItem => ({
  id,
  threadId: "t",
  runId: `run-${id}`,
  ordinal: 0,
  type,
  status: "completed",
  text,
  tool: null,
  updatedAt: "2026-01-01T00:00:00.000Z",
});
const digest = (id: string, text: string): RunDigest => ({
  runId: `run-${id}`,
  lead: item(id, text),
  reply: "",
});
const long = "长".repeat(RUN_DIGEST_LEAD_MAX);

describe("promptHistory", () => {
  it("早期摘要、已加载条目、排队消息按时间排;只要用户消息", () => {
    const entries = promptHistory(
      [digest("a", "一"), { runId: "r", lead: null, reply: "" }],
      [item("b", "二"), item("c", "回复", "assistant_message"), item("d", "说明", "notice")],
      [{ id: "q", queuedText: "三" } as Run, { id: "compact" } as Run],
    );
    expect(entries.map((entry) => entry.text)).toEqual(["一", "二", "三"]);
  });

  it("被截过的摘要跳过,并列出要加载的回合", () => {
    const older = [digest("a", long), digest("b", "短")];
    expect(promptHistory(older, [], []).map((entry) => entry.id)).toEqual(["b"]);
    expect(cutRunIds(older)).toEqual(["run-a"]);
  });

  it("连续相同的只留最新一条", () => {
    const entries = promptHistory(
      [],
      [item("a", "继续"), item("b", "继续"), item("c", "停"), item("d", "继续")],
      [],
    );
    expect(entries.map((entry) => entry.id)).toEqual(["b", "c", "d"]);
  });
});

describe("stepPromptHistory", () => {
  const entries = [
    { id: "a", text: "一" },
    { id: "b", text: "二" },
  ];

  it("从最新一条往旧翻,到头停住", () => {
    expect(stepPromptHistory(entries, null, "older")).toBe(entries[1]);
    expect(stepPromptHistory(entries, "b", "older")).toBe(entries[0]);
    expect(stepPromptHistory(entries, "a", "older")).toBe(entries[0]);
  });

  it("往新翻过最新一条回到空框;没在翻时不接这个键", () => {
    expect(stepPromptHistory(entries, "a", "newer")).toBe(entries[1]);
    expect(stepPromptHistory(entries, "b", "newer")).toBe("end");
    expect(stepPromptHistory(entries, null, "newer")).toBeNull();
    expect(stepPromptHistory([], null, "older")).toBeNull();
  });
});
