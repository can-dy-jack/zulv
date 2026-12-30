import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  createDroidUsageTracker,
  droidUsageDelta,
  findDroidSettings,
  parseDroidUsage,
} from "./acpDroidUsage.ts";

// 1.42.0 实测:子 agent 的用量只记在父会话的 inclusiveTokenUsage 里;tokenUsage 是主会话的累计,
// byModel 按实际用的模型拆分,思考是输出的子集,factoryCredits 是点数。

const MAIN = {
  inputTokens: 599,
  outputTokens: 740,
  cacheCreationTokens: 2665,
  cacheReadTokens: 68983,
  thinkingTokens: 389,
  factoryCredits: 5814,
  modelCalls: 5,
};
const CHILD = {
  inputTokens: 6,
  outputTokens: 210,
  cacheCreationTokens: 17378,
  cacheReadTokens: 17130,
  thinkingTokens: 0,
  factoryCredits: 1330,
  modelCalls: 2,
};

const settings = (extra: Record<string, unknown> = {}) =>
  ({
    model: "claude-haiku-4-5-20251001",
    tokenUsage: { ...MAIN, byModel: { "claude-haiku-4-5-20251001": MAIN } },
    inclusiveTokenUsage: {
      inputTokens: 605,
      outputTokens: 950,
      cacheCreationTokens: 20043,
      cacheReadTokens: 86113,
      thinkingTokens: 389,
      factoryCredits: 7144,
      byModel: { "claude-haiku-4-5-20251001": MAIN, "claude-haiku-5-5": CHILD },
    },
    ...extra,
  }) as unknown;

describe("parseDroidUsage", () => {
  it("prefers inclusiveTokenUsage and splits by the models actually used", () => {
    const usage = parseDroidUsage(settings())!;
    expect([...usage.keys()]).toEqual(["claude-haiku-4-5-20251001", "claude-haiku-5-5"]);
    expect(usage.get("claude-haiku-4-5-20251001")).toEqual({
      tokens: {
        input: 599,
        cacheRead: 68983,
        cacheWrite: 2665,
        output: 740,
        reasoning: 389,
      },
      credits: 5814,
    });
    expect(usage.get("claude-haiku-5-5")!.credits).toBe(1330);
  });

  it("falls back to tokenUsage under the session's model when byModel is missing", () => {
    const usage = parseDroidUsage({
      model: "claude-haiku-5-5",
      tokenUsage: { ...CHILD, byModel: {} },
    })!;
    expect([...usage.keys()]).toEqual(["claude-haiku-5-5"]);
    expect(usage.get("claude-haiku-5-5")!.tokens.output).toBe(210);
    expect(parseDroidUsage({ model: "x" })).toBeNull();
    expect(parseDroidUsage("junk")).toBeNull();
  });
});

describe("droidUsageDelta", () => {
  it("counts only what the turn added, per model", () => {
    // 这个回合跑了一个子 agent:主模型的累计没变,子 agent 的用量整个是新添的
    const before = parseDroidUsage({
      model: "claude-haiku-4-5-20251001",
      tokenUsage: { ...MAIN, byModel: {} },
    })!;
    const after = parseDroidUsage(settings())!;
    const delta = droidUsageDelta(before, after);
    expect([...delta.keys()]).toEqual(["claude-haiku-5-5"]);
    expect(delta.get("claude-haiku-5-5")).toEqual({
      tokens: { input: 6, cacheRead: 17130, cacheWrite: 17378, output: 210, reasoning: 0 },
      credits: 1330,
    });
  });

  it("drops models that spent nothing and never goes negative", () => {
    const before = new Map([
      [
        "a",
        { tokens: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5, reasoning: 0 }, credits: 2 },
      ],
    ]);
    const after = new Map([
      [
        "a",
        { tokens: { input: 4, cacheRead: 0, cacheWrite: 0, output: 5, reasoning: 0 }, credits: 3 },
      ],
    ]);
    expect([...droidUsageDelta(before, after).keys()]).toEqual(["a"]);
    expect(droidUsageDelta(before, before).size).toBe(0);
  });
});

describe("findDroidSettings and the tracker", () => {
  it("finds the settings file in a per-cwd subdirectory", () => {
    const root = mkdtempSync(join(tmpdir(), "zulv-droid-usage-"));
    const dir = join(root, "-private-tmp-probe");
    mkdirSync(dir);
    writeFileSync(join(dir, "s1.settings.json"), JSON.stringify(settings()));
    expect(findDroidSettings(root, "missing")).toBeNull();
    expect(findDroidSettings(root, "s1")).toBe(join(dir, "s1.settings.json"));
    expect(findDroidSettings(root, "../escape")).toBeNull();
  });

  it("diffs from the baseline it saw at open: fresh from zero, resumed from the file", () => {
    const root = mkdtempSync(join(tmpdir(), "zulv-droid-usage-"));
    writeFileSync(join(root, "fresh.settings.json"), "");
    const fresh = createDroidUsageTracker(root, "fresh", true);
    expect(fresh.take()).toBeNull();
    writeFileSync(join(root, "fresh.settings.json"), JSON.stringify(settings()));
    expect(fresh.take()!.size).toBe(2);
    expect(fresh.take()!.size).toBe(0);

    writeFileSync(join(root, "old.settings.json"), JSON.stringify(settings()));
    const resumed = createDroidUsageTracker(root, "old", false);
    expect(resumed.take()!.size).toBe(0);
    // 打开后会话记录又涨了:差值就是新回合(深拷贝,免得改到共享的字面量)
    const grown = JSON.parse(JSON.stringify(settings())) as {
      inclusiveTokenUsage: {
        inputTokens: number;
        byModel: Record<string, { inputTokens: number }>;
      };
    };
    grown.inclusiveTokenUsage.inputTokens = 700;
    grown.inclusiveTokenUsage.byModel["claude-haiku-4-5-20251001"]!.inputTokens = 694;
    writeFileSync(join(root, "old.settings.json"), JSON.stringify(grown));
    const delta = resumed.take()!;
    expect(delta.get("claude-haiku-4-5-20251001")!.tokens.input).toBe(95);

    // 接回的会话打开时还没有记录:第一次读到只记起点,不算历史
    writeFileSync(join(root, "late.settings.json"), "");
    const late = createDroidUsageTracker(root, "late", false);
    expect(late.take()).toBeNull();
    writeFileSync(join(root, "late.settings.json"), JSON.stringify(settings()));
    expect(late.take()).toBeNull();
    expect(late.take()!.size).toBe(0);
  });
});
