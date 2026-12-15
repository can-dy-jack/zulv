import type { AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  draftFromModel,
  emptyDraft,
  modelFromDraft,
  ownModel,
  parseTokens,
  type ModelDraft,
} from "./customModel.ts";

const draft = (patch: Partial<ModelDraft>): ModelDraft => ({ ...emptyDraft, id: "m", ...patch });

describe("parseTokens", () => {
  it("认 K / M / 逗号 / 纯数字", () => {
    expect(parseTokens("200K")).toBe(200_000);
    expect(parseTokens("1.5m")).toBe(1_500_000);
    expect(parseTokens("128,000")).toBe(128_000);
    expect(parseTokens("131072")).toBe(131_072);
  });
  it("空串是 undefined,写错是 null", () => {
    expect(parseTokens("  ")).toBeUndefined();
    expect(parseTokens("abc")).toBeNull();
    expect(parseTokens("0")).toBeNull();
    expect(parseTokens("-5")).toBeNull();
  });
});

describe("modelFromDraft", () => {
  it("只填 id 时和以前一样:名字就是 id,没有能力", () => {
    expect(modelFromDraft(draft({ id: " a/b " }))).toEqual({
      ok: true,
      model: { id: "a/b", name: "a/b" },
    });
  });

  it("填了的信息都写进去", () => {
    const result = modelFromDraft(
      draft({
        name: "My Model",
        description: "  desc ",
        contextWindow: "200k",
        maxOutput: "8192",
        imageInput: "yes",
        imageOutput: "no",
        reasoning: "yes",
        thinkingLevels: "low, high  medium,low",
      }),
    );
    expect(result).toEqual({
      ok: true,
      model: {
        id: "m",
        name: "My Model",
        description: "desc",
        capabilities: {
          contextWindow: 200_000,
          maxOutput: 8192,
          input: ["text", "image"],
          output: ["text"],
          reasoning: true,
          thinkingLevels: [{ id: "low" }, { id: "high" }, { id: "medium" }],
        },
      },
    });
  });

  it("可选上下文档位:排序去重,写错时指出", () => {
    expect(modelFromDraft(draft({ contextWindows: "1M, 200k 200K" }))).toEqual({
      ok: true,
      model: { id: "m", name: "m", capabilities: { contextWindows: [200_000, 1_000_000] } },
    });
    expect(modelFromDraft(draft({ contextWindows: "200K, big" }))).toEqual({
      ok: false,
      field: "contextWindows",
    });
  });

  it("数字写错时指出是哪一项", () => {
    expect(modelFromDraft(draft({ maxOutput: "lots" }))).toEqual({
      ok: false,
      field: "maxOutput",
    });
  });

  it("编辑时保留表单里没有的能力,不动没改的模态", () => {
    const original: AgentModel = {
      id: "m",
      name: "m",
      capabilities: {
        input: ["text", "audio", "image"],
        contextWindows: [200_000, 1_000_000],
        thinkingLevels: [{ id: "low", name: "轻" }, { id: "high" }],
        defaultThinkingLevel: "high",
      },
    };
    const result = modelFromDraft({ ...draftFromModel(original), maxOutput: "4k" }, original);
    expect(result).toEqual({
      ok: true,
      model: {
        id: "m",
        name: "m",
        capabilities: {
          contextWindows: [200_000, 1_000_000],
          maxOutput: 4000,
          input: ["text", "audio", "image"],
          thinkingLevels: [{ id: "low", name: "轻" }, { id: "high" }],
          defaultThinkingLevel: "high",
        },
      },
    });
  });

  it("编辑时档位写回表单再提交不变", () => {
    const original: AgentModel = {
      id: "m",
      name: "m",
      capabilities: { contextWindows: [131_072, 1_000_000] },
    };
    expect(draftFromModel(original).contextWindows).toBe("131072, 1M");
    expect(modelFromDraft(draftFromModel(original), original)).toEqual({
      ok: true,
      model: original,
    });
  });

  it("清空思考强度时一并去掉默认档", () => {
    const original: AgentModel = {
      id: "m",
      name: "m",
      capabilities: { thinkingLevels: [{ id: "low" }], defaultThinkingLevel: "low" },
    };
    const result = modelFromDraft({ ...draftFromModel(original), thinkingLevels: "" }, original);
    expect(result).toEqual({ ok: true, model: { id: "m", name: "m" } });
  });
});

describe("估算的能力不算用户填的", () => {
  const model: AgentModel = {
    id: "m",
    name: "M",
    capabilities: { contextWindow: 100, maxOutput: 50, reasoning: true },
    capabilitiesEstimated: true,
    estimatedFields: ["contextWindow", "reasoning"],
  };

  it("表单里不带估算值", () => {
    expect(draftFromModel(model)).toMatchObject({
      contextWindow: "",
      maxOutput: "50",
      reasoning: "unknown",
    });
  });

  it("存回服务端时不带 fusion(那是服务端读取时算的)", () => {
    expect(ownModel({ id: "m", name: "M", fusion: { main: "A", sidekick: "B" } })).toEqual({
      id: "m",
      name: "M",
    });
  });

  it("存回服务端时去掉估算字段和标记", () => {
    expect(ownModel(model)).toEqual({ id: "m", name: "M", capabilities: { maxOutput: 50 } });
  });
});
