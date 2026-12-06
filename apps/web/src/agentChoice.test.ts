import type { AgentList } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pickInitialAgent } from "./agentChoice.ts";

const agent = (id: string, available: boolean) => ({
  id,
  name: id,
  kind: "acp" as const,
  command: [id],
  builtin: false,
  available,
  enabled: id !== "off",
  capabilities: { approvals: true },
  models: [],
  favoriteModels: [],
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
