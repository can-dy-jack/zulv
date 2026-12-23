import { describe, expect, it } from "vite-plus/test";
import {
  GROK_GROUP_AUTO,
  GROK_GROUP_OFFICIAL,
  GROK_GROUP_THIRD_PARTY,
  grokModelGroup,
  grokRule,
} from "./grok.ts";
import { modelExtraCostOf, modelGrouperOf } from "./index.ts";

describe("grokModelGroup", () => {
  it("splits first-party grok-* models from third-party ones, Auto in its own group", () => {
    // 2.0.25 实测 probe 的真实模型 id
    expect(grokModelGroup("default", false)).toBe(GROK_GROUP_AUTO);
    expect(grokModelGroup("grok-4.7", false)).toBe(GROK_GROUP_OFFICIAL);
    expect(grokModelGroup("grok-4.6", false)).toBe(GROK_GROUP_OFFICIAL);
    expect(grokModelGroup("grok-4.5", false)).toBe(GROK_GROUP_OFFICIAL);
    // Cursor 自家的 composer 也含在订阅额度里(用户确认)
    expect(grokModelGroup("composer-2.5", false)).toBe(GROK_GROUP_OFFICIAL);
    expect(grokModelGroup("claude-opus-5-6", false)).toBe(GROK_GROUP_THIRD_PARTY);
    expect(grokModelGroup("gpt-6.2-sol", false)).toBe(GROK_GROUP_THIRD_PARTY);
    expect(grokModelGroup("gemini-4-neon", false)).toBe(GROK_GROUP_THIRD_PARTY);
    expect(grokModelGroup("kimi-k3", false)).toBe(GROK_GROUP_THIRD_PARTY);
    // 描述里明说是 Meta 的模型,算第三方
    expect(grokModelGroup("muse-spark-1.3", false)).toBe(GROK_GROUP_THIRD_PARTY);
  });

  it("leaves user-added models ungrouped", () => {
    expect(grokModelGroup("grok-4.7", true)).toBeUndefined();
    expect(grokModelGroup("my-model", true)).toBeUndefined();
  });
});

describe("grokRule", () => {
  it("matches the preset, registry instances and anything launched as grok", () => {
    expect(grokRule.matches({ id: "grok", command: ["grok", "agent", "stdio"] })).toBe(true);
    expect(
      grokRule.matches({ id: "mine", base: "grok-build", command: ["grok", "agent", "stdio"] }),
    ).toBe(true);
    expect(
      grokRule.matches({ id: "mine", command: ["/opt/homebrew/bin/grok", "agent", "stdio"] }),
    ).toBe(true);
    expect(grokRule.matches({ id: "kiro", command: ["kiro-cli", "acp"] })).toBe(false);
  });

  it("marks only third-party models as extra cost", () => {
    expect(grokRule.extraCostOf?.({ id: "grok-4.7", name: "Grok 4.7" })).toBeUndefined();
    expect(grokRule.extraCostOf?.({ id: "composer-2.5", name: "Composer 2.5" })).toBeUndefined();
    expect(grokRule.extraCostOf?.({ id: "default", name: "Auto" })).toBeUndefined();
    expect(grokRule.extraCostOf?.({ id: "claude-opus-5-6", name: "Claude Opus 5.6" })).toBe(true);
  });

  it("is registered in RULES", () => {
    const agent = { id: "grok", command: ["grok", "agent", "stdio"] };
    expect(modelGrouperOf(agent)).toBe(grokRule.groupOf);
    expect(modelExtraCostOf(agent)).toBe(grokRule.extraCostOf);
    expect(modelGrouperOf({ id: "kiro", command: ["kiro-cli", "acp"] })).not.toBe(grokRule.groupOf);
  });
});
