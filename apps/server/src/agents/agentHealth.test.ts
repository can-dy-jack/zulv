import type { AgentInfo } from "@zulv/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { startAgentHealth } from "./agentHealth.ts";
import type { AgentRegistry } from "./agents.ts";

const info = (id: string, patch: Partial<AgentInfo> = {}): AgentInfo => ({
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

interface Call {
  readonly id: string;
  readonly deep: boolean | undefined;
  readonly deferFailure: boolean | undefined;
}

function stub(agents: AgentInfo[], deferOnce: Set<string> = new Set()) {
  const calls: Call[] = [];
  const registry = {
    list: () => ({ agents, defaultAgentId: "a" }),
    refresh: async (id: string, options?: { deep?: boolean; deferFailure?: boolean }) => {
      calls.push({ id, deep: options?.deep, deferFailure: options?.deferFailure });
      const deferred = deferOnce.delete(id);
      return { info: agents.find((agent) => agent.id === id)!, deferred };
    },
  } as unknown as AgentRegistry;
  return { registry, calls };
}

describe("agent health", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("checks enabled, installed agents once at startup and then on every interval", async () => {
    const { registry, calls } = stub([
      info("a"),
      info("off", { enabled: false, status: "disabled" }),
      info("missing", { installed: false, status: "error" }),
    ]);
    const stop = startAgentHealth({ agents: registry, intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([{ id: "a", deep: false, deferFailure: true }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(2);
  });

  it("only goes through a session for agents already known to be signed out", async () => {
    const { registry, calls } = stub([
      info("a"),
      info("out", { status: "warning", auth: "unauthenticated" }),
    ]);
    const stop = startAgentHealth({ agents: registry, intervalMs: 1000 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.map((call) => [call.id, call.deep])).toEqual([
      ["a", false],
      ["out", true],
    ]);
    stop();
  });

  it("skips the timed checks while nobody is connected, but not the first one", async () => {
    let active = false;
    const { registry, calls } = stub([info("a")]);
    const stop = startAgentHealth({ agents: registry, intervalMs: 1000, shouldRun: () => active });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(calls).toHaveLength(1);
    active = true;
    await vi.advanceTimersByTimeAsync(1000);
    expect(calls).toHaveLength(2);
    stop();
  });

  it("rechecks a held-back failure after the retry delay", async () => {
    const { registry, calls } = stub([info("a")], new Set(["a"]));
    const stop = startAgentHealth({ agents: registry, intervalMs: 60_000, retryMs: 500 });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(2);
    stop();
  });

  it("does not retry after it is stopped", async () => {
    const { registry, calls } = stub([info("a")], new Set(["a"]));
    const stop = startAgentHealth({ agents: registry, intervalMs: 60_000, retryMs: 500 });
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1);
  });
});
