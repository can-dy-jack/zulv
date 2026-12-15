import { describe, expect, it } from "vite-plus/test";
import { brandColorOf, brandKeyOf, parseAgentIcon } from "./providerBrand.ts";

const agent = (id: string, name: string, command: string[] = []) => ({ id, name, command });

describe("provider brand", () => {
  it("recognises the built-in agents", () => {
    expect(brandKeyOf(agent("pi", "pi", ["pi"]))).toBe("pi");
    expect(brandKeyOf(agent("claude", "Claude Code", ["claude-agent-acp"]))).toBe("claude");
    expect(brandKeyOf(agent("omp", "omp", ["omp", "acp"]))).toBe("omp");
    expect(brandKeyOf(agent("opencode", "opencode", ["opencode", "acp"]))).toBe("opencode");
    expect(brandKeyOf(agent("fx", "fx", ["fx", "acp"]))).toBe("fx");
    expect(brandKeyOf(agent("hermes", "Hermes", ["hermes", "acp"]))).toBe("hermes");
    expect(brandKeyOf(agent("devin", "Devin", ["devin", "acp"]))).toBe("devin");
    expect(brandKeyOf(agent("deepseek", "DeepSeek Harness", ["deepseek-acp"]))).toBe("deepseek");
    expect(brandKeyOf(agent("gemini", "Gemini CLI", ["gemini", "--experimental-acp"]))).toBe(
      "gemini",
    );
  });

  it("recognises custom commands by executable, package or name", () => {
    expect(brandKeyOf(agent("u1", "x", ["npx", "-y", "@zed-industries/claude-code-acp"]))).toBe(
      "claude",
    );
    expect(brandKeyOf(agent("u2", "My codex", ["/opt/bin/codex-acp"]))).toBe("codex");
    expect(brandKeyOf(agent("u3", "Qwen Code", ["qwen", "--acp"]))).toBe("qwen");
    expect(brandKeyOf(agent("u4", "cursor", ["cursor-agent", "acp"]))).toBe("cursor");
    expect(brandKeyOf(agent("command-code", "Command Code"))).toBe("commandcode");
    expect(brandKeyOf(agent("u8", "My Agent", ["cmd", "acp"]))).toBe("commandcode");
    expect(brandKeyOf(agent("u9", "x", ["npx", "-y", "command-code", "acp"]))).toBe("commandcode");
    expect(brandKeyOf(agent("u11", "x", ["npx", "-y", "deepseek-acp@0.13.0"]))).toBe("deepseek");
  });

  it("matches whole words only, and ignores option arguments and directories", () => {
    expect(brandKeyOf(agent("u5", "Example", ["/usr/local/sample-agent"]))).toBeNull();
    expect(brandKeyOf(agent("u6", "tool", ["tool", "--session-dir", "/tmp/pi"]))).toBeNull();
    expect(brandKeyOf(agent("u7", "tool", ["/Users/pi/bin/tool"]))).toBeNull();
    expect(brandKeyOf(agent("u10", "My Command", ["/usr/local/bin/my-code"]))).toBeNull();
    expect(brandKeyOf(agent("demo", "Demo"))).toBeNull();
  });

  it("knows the colour of brands that have one", () => {
    expect(brandColorOf("claude")).toBe("#d97757");
    expect(brandColorOf("deepseek")).toBe("#4d6bfe");
    expect(brandColorOf("codex")).toBeUndefined();
  });
});

describe("parseAgentIcon", () => {
  it("reads a built-in brand or an uploaded PNG, and ignores everything else", () => {
    expect(parseAgentIcon("brand:claude")).toEqual({ kind: "brand", key: "claude" });
    expect(parseAgentIcon("data:image/png;base64,iVBORw0KGgo=")).toEqual({
      kind: "image",
      url: "data:image/png;base64,iVBORw0KGgo=",
    });
    for (const bad of [
      undefined,
      "",
      "brand:Has Space",
      "https://example.com/a.png",
      "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
      'data:image/png;base64,AAAA")',
    ])
      expect(parseAgentIcon(bad)).toBeNull();
  });
});
