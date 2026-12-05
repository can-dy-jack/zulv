import { describe, expect, it } from "vite-plus/test";
import { resolveProvider } from "./providers.ts";

const fake = ["node", "fake-agent.ts"];

describe("resolveProvider", () => {
  it("defaults to ACP with the built-in fake agent, which supports approvals", () => {
    const provider = resolveProvider({}, fake);
    expect(provider).toMatchObject({ id: "acp", description: "acp (built-in fake agent)" });
    expect(provider.adapter.capabilities).toEqual({ approvals: true });
  });

  it("uses ZULV_AGENT_COMMAND for ACP", () => {
    expect(resolveProvider({ ZULV_AGENT_COMMAND: "opencode acp" }, fake).description).toBe(
      "acp (opencode acp)",
    );
  });

  it("selects pi, which declares no approvals", () => {
    const provider = resolveProvider({ ZULV_PROVIDER: "pi" }, fake);
    expect(provider).toMatchObject({ id: "pi", description: "pi (pi)" });
    expect(provider.adapter.capabilities).toEqual({ approvals: false });
    expect(
      resolveProvider({ ZULV_PROVIDER: "pi", ZULV_PI_COMMAND: "/opt/pi" }, fake).description,
    ).toBe("pi (/opt/pi)");
  });

  it("rejects unknown providers", () => {
    expect(() => resolveProvider({ ZULV_PROVIDER: "nope" }, fake)).toThrow(/Unknown ZULV_PROVIDER/);
  });
});
