import { describe, expect, it } from "vite-plus/test";
import {
  KIRO_AUTOPILOT_CONFIG_ID,
  kiroAutopilotValue,
  parseKiroContextBreakdown,
  parseKiroContextPercent,
  parseKiroTurnCredits,
} from "./acpKiro.ts";

describe("parseKiroTurnCredits", () => {
  const completion = (kiro: Record<string, unknown>) => ({
    kiro: { kind: "turn_completion", status: "success", ...kiro },
  });
  it("reads the turn's credits from real Kiro 3.14.0 output", () => {
    expect(
      parseKiroTurnCredits(
        completion({
          elapsedTime: 3735,
          promptTurnSummaries: [
            {
              unit: "credit",
              unitPlural: "credits",
              usage: 0.1004007769485904,
              usedTools: ["read_file"],
            },
          ],
        }),
      ),
    ).toEqual([{ unit: "credit", unitPlural: "credits", amount: 0.1004007769485904 }]);
  });
  it("adds up summaries of the same unit and drops zero or broken ones", () => {
    expect(
      parseKiroTurnCredits(
        completion({
          promptTurnSummaries: [
            { unit: "credit", usage: 0.25 },
            { unit: "credit", unitPlural: "credits", usage: 0.5 },
            { unit: "credit", usage: 0 },
            { usage: 1 },
            "junk",
          ],
        }),
      ),
    ).toEqual([{ unit: "credit", amount: 0.75 }]);
  });
  it("ignores the session total, replayed history and other session info", () => {
    expect(
      parseKiroTurnCredits({
        kiro: { kind: "session_usage", credits: [{ unit: "credit", usage: 1 }] },
      }),
    ).toBeNull();
    expect(
      parseKiroTurnCredits(
        completion({ replay: true, promptTurnSummaries: [{ unit: "credit", usage: 1 }] }),
      ),
    ).toBeNull();
    expect(parseKiroTurnCredits(completion({ promptTurnSummaries: [] }))).toBeNull();
    expect(parseKiroTurnCredits({ codex: {} })).toBeNull();
    expect(parseKiroTurnCredits(undefined)).toBeNull();
  });
});

describe("parseKiroContextBreakdown", () => {
  const entry = (tokens: number, percent: number) => ({ tokens, percent });
  const parse = (breakdown: unknown) => parseKiroContextBreakdown({ kiro: { breakdown } });

  // 3.14.0 实测:第一次模型请求之后 tokens 对不上,只有 percent 加起来等于总占用
  it("keeps each category's share of the window", () => {
    const result = parse({
      contextFiles: entry(0, 0),
      tools: { ...entry(10948, 1.1), builtin: entry(10948, 1.1), mcp: entry(0, 0) },
      memory: entry(0, 0),
      kiroResponses: entry(1, 0.1),
      yourPrompts: entry(7, 0.6),
      sessionFiles: entry(0, 0),
    });
    expect(result?.size).toBeNull();
    expect(result?.categories.map((c) => [c.key, c.tokens])).toEqual([
      ["systemTools", 10948],
      ["messages", 8],
    ]);
    expect(result?.categories[0]?.percent).toBe(1.1);
    expect(result?.categories[1]?.percent).toBeCloseTo(0.7);
  });

  it("maps memory, unsplit tools and the file categories", () => {
    const result = parse({
      tools: entry(5000, 1),
      memory: entry(2000, 0.5),
      contextFiles: entry(1000, 0.2),
      sessionFiles: entry(2000, 0.4),
    });
    expect(result?.categories.map((c) => [c.key, c.label])).toEqual([
      ["systemTools", "Tools"],
      ["memoryFiles", "Memory"],
      [null, "Context Files"],
      [null, "Session Files"],
    ]);
  });

  it("returns null for empty, missing or malformed meta", () => {
    expect(parse({ memory: entry(0, 0) })).toBeNull();
    expect(parse("not-an-object")).toBeNull();
    expect(parseKiroContextBreakdown(null)).toBeNull();
    expect(parseKiroContextBreakdown({ kiro: {} })).toBeNull();
  });
});

describe("parseKiroContextPercent", () => {
  it("reads the overall usage percentage", () => {
    expect(parseKiroContextPercent({ kiro: { contextUsage: { usagePercentage: 1.77 } } })).toBe(
      1.77,
    );
    expect(parseKiroContextPercent({ kiro: { usagePercentage: 0 } })).toBe(0);
    expect(parseKiroContextPercent({ kiro: { kind: "turn_end" } })).toBeNull();
    expect(parseKiroContextPercent(undefined)).toBeNull();
  });
});

describe("kiroAutopilotValue", () => {
  it("maps full-access to on", () => {
    expect(kiroAutopilotValue("full-access")).toBe("on");
  });

  it("maps everything else to off (most restrictive)", () => {
    expect(kiroAutopilotValue("approval-required")).toBe("off");
    expect(kiroAutopilotValue("auto-accept-edits")).toBe("off");
    expect(kiroAutopilotValue("smart-approve")).toBe("off");
  });
});

describe("KIRO_AUTOPILOT_CONFIG_ID", () => {
  it("is the autopilot config id", () => {
    expect(KIRO_AUTOPILOT_CONFIG_ID).toBe("autopilot");
  });
});
