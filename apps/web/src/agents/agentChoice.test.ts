import type { AgentInfo, AgentList } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { agentProblem, isPickable, pickInitialAgent } from "./agentChoice.ts";

const agent = (id: string, installed: boolean, patch: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name: id,
  kind: "acp" as const,
  command: [id],
  builtin: false,
  source: "command",
  listed: true,
  envNames: [],
  installed,
  enabled: id !== "off",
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
  agents: [agent("pi", true), agent("opencode", false), agent("demo", true), agent("off", true)],
  defaultAgentId: "pi",
};

describe("pickInitialAgent", () => {
  it("prefers the last choice when it is still there and installed", () => {
    expect(pickInitialAgent(list, "demo")).toBe("demo");
  });

  it("falls back to the server default when the last choice is gone or not installed", () => {
    expect(pickInitialAgent(list, "opencode")).toBe("pi");
    expect(pickInitialAgent(list, "off")).toBe("pi");
    expect(pickInitialAgent(list, "removed")).toBe("pi");
    expect(pickInitialAgent(list, null)).toBe("pi");
  });
});

describe("agentProblem", () => {
  it("names why a provider cannot be used, in priority order", () => {
    expect(agentProblem(agent("a", true))).toBeNull();
    expect(agentProblem(agent("off", true))).toBe("disabled");
    expect(agentProblem(agent("a", false, { enabled: false }))).toBe("disabled");
    expect(agentProblem(agent("a", false))).toBe("notInstalled");
    expect(agentProblem(agent("a", true, { status: "warning", auth: "unauthenticated" }))).toBe(
      "notSignedIn",
    );
    expect(agentProblem(agent("a", true, { status: "error" }))).toBe("failed");
  });

  it("only offers providers without a problem; an unknown sign-in state is fine", () => {
    expect(isPickable(agent("a", true, { auth: "unknown" }))).toBe(true);
    expect(isPickable(agent("a", true, { auth: "authenticated" }))).toBe(true);
    expect(isPickable(agent("a", true, { status: "error" }))).toBe(false);
  });
});
