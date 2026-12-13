import type { AgentInfo, AgentList } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  defaultProfileFor,
  deriveAgentId,
  envFromRows,
  newEnvRow,
  pickNextInstanceColor,
  pickRegistryPreview,
  profileEquals,
  registryBase,
  slugOf,
  suggestedExtraName,
  takenIds,
  validateAgentId,
  validateProfile,
} from "./addProvider.ts";

const agent = (id: string, patch: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name: id,
  kind: "acp",
  command: [id],
  builtin: false,
  source: "command",
  listed: true,
  envNames: [],
  installed: true,
  enabled: true,
  status: "ready",
  auth: "unknown",
  version: null,
  checkedAt: null,
  capabilities: { approvals: true },
  models: [],
  favoriteModels: [],
  ...patch,
});

const list: AgentList = {
  agents: [
    agent("pi", { builtin: true, source: "builtin" }),
    agent("claude", { builtin: true, source: "builtin", listed: false }),
    agent("omp", { builtin: true, source: "builtin", listed: false }),
    agent("mine"),
  ],
  defaultAgentId: "pi",
};

describe("takenIds", () => {
  it("lets a preset enable its own hidden default slot but not another preset's", () => {
    expect([...takenIds(list, "claude")].sort()).toEqual(["mine", "omp", "pi"]);
    expect([...takenIds(list, null)].sort()).toEqual(["claude", "mine", "omp", "pi"]);
  });
});

describe("deriveAgentId", () => {
  it("uses the preset id for the default name when it is free", () => {
    expect(deriveAgentId("claude", "Claude Code", "Claude Code", new Set())).toBe("claude");
    expect(deriveAgentId("claude", "", "Claude Code", new Set())).toBe("claude");
  });

  it("slugs a custom name onto the preset id and avoids collisions", () => {
    expect(deriveAgentId("claude", "Work Account", "Claude Code", new Set())).toBe(
      "claude_work_account",
    );
    expect(deriveAgentId("claude", "Work", "Claude Code", new Set(["claude_work"]))).toBe(
      "claude_work_2",
    );
    expect(deriveAgentId("claude", "Claude Code", "Claude Code", new Set(["claude"]))).toBe(
      "claude_2",
    );
  });

  it("falls back to the preset id when the name has no latin letters", () => {
    expect(deriveAgentId("claude", "工作", "Claude Code", new Set(["claude"]))).toBe("claude_2");
    expect(deriveAgentId("claude", "工作", "Claude Code", new Set())).toBe("claude");
  });

  it("stays within 64 characters", () => {
    const id = deriveAgentId("claude", "x".repeat(100), "Claude Code", new Set());
    expect(id).toHaveLength(64);
    const next = deriveAgentId("claude", "x".repeat(100), "Claude Code", new Set([id]));
    expect(next).toHaveLength(64);
    expect(next.endsWith("_2")).toBe(true);
  });
});

describe("registryBase", () => {
  it("makes a letter-first prefix from a registry id", () => {
    expect(registryBase("qwen-code")).toBe("qwen_code");
    expect(registryBase("pi-acp")).toBe("pi_acp");
    expect(registryBase("2fast")).toBe("acp_2fast");
    expect(registryBase("a.b")).toBe("a_b");
  });
});

describe("validateAgentId / slugOf", () => {
  it("checks format and conflicts", () => {
    const taken = new Set(["a"]);
    expect(validateAgentId("", taken)).toBe("required");
    expect(validateAgentId("1a", taken)).toBe("format");
    expect(validateAgentId("a b", taken)).toBe("format");
    expect(validateAgentId("a", taken)).toBe("taken");
    expect(validateAgentId("b_2-x", taken)).toBeNull();
  });

  it("slugs", () => {
    expect(slugOf("  Hello, World! ")).toBe("hello_world");
    expect(slugOf("工作")).toBe("");
  });
});

describe("envFromRows", () => {
  it("drops blank rows and keeps values", () => {
    expect(envFromRows([newEnvRow("A", "1"), newEnvRow("", "x"), newEnvRow(" B ", "")])).toEqual({
      env: { A: "1", B: "" },
      problem: null,
    });
  });

  it("reports bad and duplicate names", () => {
    expect(envFromRows([newEnvRow("1A", "x")])).toEqual({ problem: "name" });
    expect(envFromRows([newEnvRow("A", "1"), newEnvRow("A", "2")])).toEqual({
      problem: "duplicate",
    });
  });
});

describe("pickRegistryPreview", () => {
  it("takes the verified, installable entries in order and deduplicates by brand", () => {
    const preview = pickRegistryPreview(
      [
        { id: "gemini-cli", name: "Gemini CLI", verified: true },
        { id: "gemini-alt", name: "Gemini Alt", verified: true },
        { id: "unknown-tool", name: "Unknown Tool", verified: true },
        { id: "github-copilot", name: "GitHub Copilot", verified: true },
        { id: "qwen-code", name: "Qwen Code", verified: false },
        { id: "cline-acp", name: "Cline", verified: true, supported: false },
      ],
      9,
      2,
    );
    expect(preview.icons.map((agent) => agent.id)).toEqual(["gemini-cli", "unknown-tool"]);
    expect(preview.total).toBe(4);
    expect(preview.all).toBe(9);
    expect(preview.overflow).toBe(2);
  });

  it("is empty when nothing is verified", () => {
    const preview = pickRegistryPreview([{ id: "alpha", name: "Alpha", verified: false }]);
    expect(preview).toEqual({ icons: [], total: 0, all: 1, overflow: 0 });
  });
});

describe("profile helpers", () => {
  it("defaults extra instances of supported providers to managed with shared config", () => {
    const claude = {
      supported: true,
      canShareConfig: true,
      envVar: "CLAUDE_CONFIG_DIR",
      defaultDir: "~/.claude",
    };
    const copilot = {
      supported: true,
      canShareConfig: false,
      envVar: "COPILOT_HOME",
      defaultDir: "~/.copilot",
    };
    expect(defaultProfileFor({ isolation: claude, isExtraInstance: true })).toEqual({
      mode: "managed",
      shareConfig: true,
    });
    expect(defaultProfileFor({ isolation: claude, isExtraInstance: false })).toEqual({
      mode: "default",
    });
    expect(defaultProfileFor({ isolation: copilot, isExtraInstance: true })).toEqual({
      mode: "managed",
    });
    expect(
      defaultProfileFor({
        isolation: { supported: false, canShareConfig: false },
        isExtraInstance: true,
      }),
    ).toEqual({ mode: "default" });
  });

  it("validates custom profile paths and compares equality", () => {
    expect(validateProfile({ mode: "default" })).toBeNull();
    expect(validateProfile({ mode: "managed" })).toBeNull();
    expect(validateProfile({ mode: "custom", path: "   " })).toBe("pathRequired");
    expect(validateProfile({ mode: "custom", path: "relative/dir" })).toBe("pathAbsolute");
    expect(validateProfile({ mode: "custom", path: "~/.claude-work" })).toBeNull();
    expect(validateProfile({ mode: "custom", path: "/var/claude-work" })).toBeNull();
    expect(validateProfile({ mode: "custom", path: "C:\\claude-work" })).toBeNull();

    expect(profileEquals({ mode: "default" }, undefined)).toBe(true);
    expect(
      profileEquals(
        { mode: "managed", shareConfig: true },
        { mode: "managed", shareConfig: false },
      ),
    ).toBe(false);
    expect(
      profileEquals(
        { mode: "custom", path: "~/.claude-work" },
        { mode: "custom", path: " ~/.claude-work " },
      ),
    ).toBe(true);
  });

  it("suggests non-clashing extra instance names and next unused colors", () => {
    expect(suggestedExtraName("Codex", ["Codex"])).toBe("Codex 2");
    expect(suggestedExtraName("Codex", ["Codex", "Codex 2"])).toBe("Codex 3");
    expect(suggestedExtraName("Codex", [])).toBe("Codex");

    // 已有 1 份未上色默认实例时,跳过第 1 个颜色(留给首份),给第 2 份分配第 2 个颜色
    expect(pickNextInstanceColor([undefined])).toBe("#3fb36b");
    expect(pickNextInstanceColor(["#3d8bff", "#3fb36b"])).toBe("#f0913a");
  });
});
