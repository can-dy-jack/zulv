import { describe, expect, it } from "vite-plus/test";
import {
  KIRO_AUTOPILOT_CONFIG_ID,
  kiroAutopilotValue,
  parseKiroContextBreakdown,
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
  it("parses the full breakdown from real Kiro 3.13.0 output", () => {
    const meta = {
      kiro: {
        contextUsage: { usagePercentage: 1.1, summarizationThreshold: 80 },
        breakdown: {
          contextFiles: { tokens: 0, percent: 0, items: [] },
          tools: {
            tokens: 6287,
            percent: 0.6,
            builtin: { tokens: 6287, percent: 0.6 },
            mcp: { tokens: 0, percent: 0 },
          },
          memory: { tokens: 0, percent: 0 },
          kiroResponses: { tokens: 0, percent: 0 },
          yourPrompts: { tokens: 4531, percent: 0.5 },
          sessionFiles: { tokens: 0, percent: 0, items: [] },
        },
        kind: "context_usage",
        usagePercentage: 1.1,
        summarizationThreshold: 80,
      },
    };
    const result = parseKiroContextBreakdown(meta);
    expect(result).not.toBeNull();
    expect(result!.used).toBe(6287 + 4531);
    // tools.builtin → systemTools, yourPrompts → messages
    const keys = result!.categories.map((c) => c.key);
    expect(keys).toContain("systemTools");
    expect(keys).toContain("messages");
    // 0-token 的分类不出现
    expect(keys).not.toContain("mcpTools");
    expect(keys).not.toContain("memoryFiles");
    // size 从 usagePercentage 反推:10818 / 1.1 * 100 ≈ 983454
    expect(result!.size).toBeGreaterThan(0);
  });

  it("skips zero-token categories", () => {
    const meta = {
      kiro: {
        breakdown: {
          tools: { tokens: 0, percent: 0, builtin: { tokens: 0 }, mcp: { tokens: 0 } },
          memory: { tokens: 0 },
          yourPrompts: { tokens: 0 },
          kiroResponses: { tokens: 0 },
        },
      },
    };
    expect(parseKiroContextBreakdown(meta)).toBeNull();
  });

  it("returns null for missing or malformed meta", () => {
    expect(parseKiroContextBreakdown(null)).toBeNull();
    expect(parseKiroContextBreakdown({})).toBeNull();
    expect(parseKiroContextBreakdown({ kiro: {} })).toBeNull();
    expect(parseKiroContextBreakdown({ kiro: { breakdown: "not-an-object" } })).toBeNull();
  });

  it("handles tools without builtin/mcp split", () => {
    const meta = {
      kiro: {
        breakdown: {
          tools: { tokens: 5000, percent: 1 },
          yourPrompts: { tokens: 3000 },
        },
      },
    };
    const result = parseKiroContextBreakdown(meta);
    expect(result).not.toBeNull();
    expect(result!.used).toBe(8000);
    const toolsCat = result!.categories.find((c) => c.key === "systemTools");
    expect(toolsCat?.tokens).toBe(5000);
  });

  it("maps memory to memoryFiles", () => {
    const meta = {
      kiro: {
        breakdown: {
          memory: { tokens: 2000, percent: 0.5 },
        },
      },
    };
    const result = parseKiroContextBreakdown(meta);
    expect(result).not.toBeNull();
    const memCat = result!.categories.find((c) => c.key === "memoryFiles");
    expect(memCat?.tokens).toBe(2000);
    expect(memCat?.label).toBe("Memory");
  });

  it("combines yourPrompts and kiroResponses into messages", () => {
    const meta = {
      kiro: {
        breakdown: {
          yourPrompts: { tokens: 3000 },
          kiroResponses: { tokens: 5000 },
        },
      },
    };
    const result = parseKiroContextBreakdown(meta);
    expect(result).not.toBeNull();
    const msgCat = result!.categories.find((c) => c.key === "messages");
    expect(msgCat?.tokens).toBe(8000);
  });

  it("keeps unmapped categories with null key and original label", () => {
    const meta = {
      kiro: {
        breakdown: {
          contextFiles: { tokens: 1000 },
          sessionFiles: { tokens: 2000 },
        },
      },
    };
    const result = parseKiroContextBreakdown(meta);
    expect(result).not.toBeNull();
    const nullKeyCats = result!.categories.filter((c) => c.key === null);
    expect(nullKeyCats).toHaveLength(2);
    expect(nullKeyCats.map((c) => c.label)).toContain("Context Files");
    expect(nullKeyCats.map((c) => c.label)).toContain("Session Files");
  });

  it("derives size from usagePercentage when available", () => {
    const meta = {
      kiro: {
        contextUsage: { usagePercentage: 50 },
        breakdown: {
          yourPrompts: { tokens: 1000 },
        },
      },
    };
    const result = parseKiroContextBreakdown(meta);
    expect(result).not.toBeNull();
    // 1000 / 50 * 100 = 2000
    expect(result!.size).toBe(2000);
  });

  it("size is null when usagePercentage is missing", () => {
    const meta = {
      kiro: {
        breakdown: {
          yourPrompts: { tokens: 1000 },
        },
      },
    };
    const result = parseKiroContextBreakdown(meta);
    expect(result).not.toBeNull();
    expect(result!.size).toBeNull();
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
