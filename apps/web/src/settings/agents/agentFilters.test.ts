import type { AgentInfo } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  availableTabsForAgent,
  envEquals,
  filterProviders,
  formatAgentAccount,
  matchesModelFilter,
  needsAgentAttention,
  providerCounts,
} from "./agentFilters.ts";

function fakeAgent(overrides: Partial<AgentInfo> = {}): AgentInfo {
  return {
    id: "claude",
    name: "Claude Code",
    kind: "acp",
    source: "builtin",
    builtin: true,
    listed: true,
    enabled: true,
    installed: true,
    auth: "authenticated",
    version: "1.0.0",
    checkedAt: 1000,
    command: ["claude-acp"],
    capabilities: {
      approvals: true,
      sessionLoad: true,
      modes: true,
      models: true,
      images: true,
    },
    ...overrides,
  } as AgentInfo;
}

describe("agentFilters", () => {
  const ready = fakeAgent({
    id: "claude",
    name: "Claude Code",
    account: { label: "alice@corp.com", detail: "Pro" },
  });
  const unauthed = fakeAgent({
    id: "codex",
    name: "Codex",
    auth: "unauthenticated",
  });
  const missing = fakeAgent({
    id: "devin",
    name: "Devin",
    installed: false,
  });
  const disabled = fakeAgent({
    id: "grok",
    name: "Grok",
    enabled: false,
    installed: false,
  });
  const demo = fakeAgent({ id: "demo", name: "Demo" });

  it("formats account labels with optional detail", () => {
    expect(formatAgentAccount(ready)).toBe("alice@corp.com (Pro)");
    expect(formatAgentAccount(unauthed)).toBeNull();
  });

  it("identifies enabled agents needing attention and counts groups accurately", () => {
    expect(needsAgentAttention(ready)).toBe(false);
    expect(needsAgentAttention(unauthed)).toBe(true);
    expect(needsAgentAttention(missing)).toBe(true);
    expect(needsAgentAttention(disabled)).toBe(false);
    expect(providerCounts([ready, unauthed, missing, disabled])).toEqual({
      all: 4,
      enabled: 3,
      attention: 2,
    });
  });

  it("filters providers by status mode and query across name, id, and account", () => {
    const all = [ready, unauthed, missing, disabled];
    expect(filterProviders(all, "", "enabled").map((a) => a.id)).toEqual([
      "claude",
      "codex",
      "devin",
    ]);
    expect(filterProviders(all, "", "attention").map((a) => a.id)).toEqual(["codex", "devin"]);
    expect(filterProviders(all, "alice@corp", "all").map((a) => a.id)).toEqual(["claude"]);
    expect(filterProviders(all, "pro", "enabled").map((a) => a.id)).toEqual(["claude"]);
    expect(filterProviders(all, "devin", "attention").map((a) => a.id)).toEqual(["devin"]);
  });

  it("filters models across all five filter modes", () => {
    expect(matchesModelFilter("all", { favorite: false, hidden: true, custom: false })).toBe(true);
    expect(matchesModelFilter("favorite", { favorite: true, hidden: false, custom: false })).toBe(
      true,
    );
    expect(matchesModelFilter("favorite", { favorite: false, hidden: false, custom: false })).toBe(
      false,
    );
    expect(matchesModelFilter("visible", { favorite: false, hidden: false, custom: false })).toBe(
      true,
    );
    expect(matchesModelFilter("visible", { favorite: false, hidden: true, custom: true })).toBe(
      true,
    );
    expect(matchesModelFilter("hidden", { favorite: false, hidden: true, custom: false })).toBe(
      true,
    );
    expect(matchesModelFilter("hidden", { favorite: false, hidden: true, custom: true })).toBe(
      false,
    );
    expect(matchesModelFilter("custom", { favorite: false, hidden: false, custom: true })).toBe(
      true,
    );
  });

  it("compares env records accurately for dirty checking", () => {
    expect(envEquals({ A: "1", B: "2" }, { B: "2", A: "1" })).toBe(true);
    expect(envEquals({ A: "1" }, { A: "2" })).toBe(false);
    expect(envEquals({ A: "1" }, { A: "1", B: "" })).toBe(false);
  });

  it("hides advanced tab for demo agent and includes quota tab only when supported", () => {
    expect(availableTabsForAgent(ready, false)).toEqual([
      "overview",
      "models",
      "customize",
      "advanced",
    ]);
    expect(availableTabsForAgent(ready, true)).toEqual([
      "overview",
      "models",
      "quota",
      "customize",
      "advanced",
    ]);
    expect(availableTabsForAgent(demo, true)).toEqual(["overview", "models", "customize"]);
  });
});
