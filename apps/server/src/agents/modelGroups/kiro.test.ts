import { describe, expect, it } from "vite-plus/test";
import { kiroModelGroup, kiroRule } from "./kiro.ts";

describe("kiroModelGroup", () => {
  it("groups by vendor prefix", () => {
    expect(kiroModelGroup("claude-opus-5.5", false)).toBe("Anthropic");
    expect(kiroModelGroup("claude-sonnet-4.5", false)).toBe("Anthropic");
    expect(kiroModelGroup("claude-haiku-4.5", false)).toBe("Anthropic");
    expect(kiroModelGroup("gpt-5.6-sol", false)).toBe("OpenAI");
    expect(kiroModelGroup("gpt-5.6-luna", false)).toBe("OpenAI");
    expect(kiroModelGroup("grok-4.7", false)).toBe("xAI");
    expect(kiroModelGroup("kimi-k3", false)).toBe("Moonshot AI");
    expect(kiroModelGroup("deepseek-3.2", false)).toBe("DeepSeek");
    expect(kiroModelGroup("minimax-m2.5", false)).toBe("MiniMax");
    expect(kiroModelGroup("minimax-m2.1", false)).toBe("MiniMax");
    expect(kiroModelGroup("glm-5", false)).toBe("Z.AI");
    expect(kiroModelGroup("qwen3-coder-next", false)).toBe("Qwen");
    expect(kiroModelGroup("amazon-ergo", false)).toBe("Amazon");
  });

  it("groups auto into Optimized Routing", () => {
    expect(kiroModelGroup("auto", false)).toBe("Optimized Routing");
    expect(kiroModelGroup("auto-something", false)).toBe("Optimized Routing");
  });

  it("groups custom models into Custom Models", () => {
    expect(kiroModelGroup("my-custom-model", true)).toBe("Custom Models");
    expect(kiroModelGroup("claude-opus-5.5", true)).toBe("Custom Models");
  });

  it("falls back to Other for unrecognized prefixes", () => {
    expect(kiroModelGroup("unknown-model", false)).toBe("Other");
    expect(kiroModelGroup("foo-bar", false)).toBe("Other");
  });

  it("is case-insensitive", () => {
    expect(kiroModelGroup("Claude-Opus-5.5", false)).toBe("Anthropic");
    expect(kiroModelGroup("GPT-5.6-SOL", false)).toBe("OpenAI");
  });
});

describe("kiroRule", () => {
  it("matches kiro agent by id", () => {
    expect(kiroRule.matches({ id: "kiro", command: ["kiro-cli", "acp"] })).toBe(true);
  });

  it("matches kiro agent by base", () => {
    expect(kiroRule.matches({ id: "my-kiro", base: "kiro", command: ["kiro-cli", "acp"] })).toBe(
      true,
    );
  });

  it("matches kiro-cli binary name", () => {
    expect(kiroRule.matches({ id: "custom", command: ["kiro-cli", "acp"] })).toBe(true);
    expect(kiroRule.matches({ id: "custom", command: ["/usr/local/bin/kiro-cli", "acp"] })).toBe(
      true,
    );
  });

  it("does not match other agents", () => {
    expect(kiroRule.matches({ id: "claude", command: ["claude"] })).toBe(false);
    expect(kiroRule.matches({ id: "codex", command: ["codex"] })).toBe(false);
  });
});
