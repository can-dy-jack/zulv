import type { AgentInfo, AgentList, AgentModel } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  EMPTY_SELECTION,
  SELECTION_KEY,
  parseRemembered,
  readRemembered,
  rememberContext,
  rememberLevel,
  rememberPick,
  rememberRuntimeMode,
  resolveRemembered,
  writeRemembered,
} from "./lastSelection.ts";

const model = (id: string, capabilities: AgentModel["capabilities"] = {}): AgentModel => ({
  id,
  name: id,
  capabilities,
});
const agent = (id: string, models: AgentModel[], patch: Partial<AgentInfo> = {}): AgentInfo => ({
  id,
  name: id,
  kind: "acp" as const,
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
  models,
  favoriteModels: [],
  ...patch,
});

const levels = (...ids: string[]) => ids.map((id) => ({ id }));
const list: AgentList = {
  agents: [
    agent("pi", [
      model("fast"),
      model("smart", {
        thinkingLevels: levels("low", "high"),
        contextWindows: [200_000, 1_000_000],
      }),
    ]),
    agent("codex", [model("gpt", { thinkingLevels: levels("low", "high") })]),
    agent("gone", [model("x")], { installed: false }),
  ],
  defaultAgentId: "pi",
};

describe("resolveRemembered", () => {
  it("没记过:服务端默认 Provider,其余都是默认", () => {
    expect(resolveRemembered(list, EMPTY_SELECTION)).toEqual({
      agentId: "pi",
      modelId: null,
      thinkingLevel: null,
      contextWindow: null,
      runtimeMode: "approval-required",
    });
  });

  it("记住上次的 Provider、模型、强度和上下文大小", () => {
    let remembered = rememberPick(EMPTY_SELECTION, { agentId: "pi", modelId: "smart" });
    remembered = rememberLevel(remembered, { agentId: "pi", modelId: "smart" }, "high");
    remembered = rememberContext(remembered, { agentId: "pi", modelId: "smart" }, 1_000_000);
    expect(resolveRemembered(list, remembered)).toEqual({
      agentId: "pi",
      modelId: "smart",
      thinkingLevel: "high",
      contextWindow: 1_000_000,
      runtimeMode: "approval-required",
    });
    expect(
      resolveRemembered(list, rememberRuntimeMode(remembered, "full-access")).runtimeMode,
    ).toBe("full-access");
  });

  it("每个 Provider 各记各的模型:换走再换回来还是上次用的", () => {
    let remembered = rememberPick(EMPTY_SELECTION, { agentId: "pi", modelId: "smart" });
    remembered = rememberPick(remembered, { agentId: "codex", modelId: "gpt" });
    expect(resolveRemembered(list, remembered).modelId).toBe("gpt");
    remembered = rememberPick(remembered, { agentId: "pi", modelId: null });
    expect(resolveRemembered(list, remembered)).toMatchObject({ agentId: "pi", modelId: null });
    remembered = rememberPick(remembered, { agentId: "pi", modelId: "smart" });
    expect(resolveRemembered(list, remembered).modelId).toBe("smart");
  });

  it("强度按 (Provider, 模型) 记:换模型不串", () => {
    let remembered = rememberPick(EMPTY_SELECTION, { agentId: "pi", modelId: "smart" });
    remembered = rememberLevel(remembered, { agentId: "pi", modelId: "smart" }, "high");
    remembered = rememberPick(remembered, { agentId: "pi", modelId: "fast" });
    expect(resolveRemembered(list, remembered).thinkingLevel).toBeNull();
    remembered = rememberPick(remembered, { agentId: "pi", modelId: "smart" });
    expect(resolveRemembered(list, remembered).thinkingLevel).toBe("high");
  });

  it("上下文大小选回默认(null)就忘掉", () => {
    const selection = { agentId: "pi", modelId: "smart" };
    let remembered = rememberPick(EMPTY_SELECTION, selection);
    remembered = rememberContext(remembered, selection, 1_000_000);
    remembered = rememberContext(remembered, selection, null);
    expect(resolveRemembered(list, remembered).contextWindow).toBeNull();
  });

  it("Provider 不能用了回到默认;模型、强度、大小不再提供就不发出去", () => {
    expect(
      resolveRemembered(list, rememberPick(EMPTY_SELECTION, { agentId: "gone", modelId: "x" })),
    ).toMatchObject({ agentId: "pi", modelId: null });
    const remembered = rememberLevel(
      rememberPick(EMPTY_SELECTION, { agentId: "pi", modelId: "removed" }),
      { agentId: "pi", modelId: "removed" },
      "high",
    );
    expect(resolveRemembered(list, remembered)).toMatchObject({
      modelId: null,
      thinkingLevel: null,
    });
    const stale = rememberContext(
      rememberLevel(
        rememberPick(EMPTY_SELECTION, { agentId: "pi", modelId: "smart" }),
        { agentId: "pi", modelId: "smart" },
        "max",
      ),
      { agentId: "pi", modelId: "smart" },
      500_000,
    );
    expect(resolveRemembered(list, stale)).toMatchObject({
      modelId: "smart",
      thinkingLevel: null,
      contextWindow: null,
    });
  });
});

describe("storage", () => {
  const memory = (initial: Record<string, string> = {}) => {
    const data = new Map(Object.entries(initial));
    return {
      storage: {
        getItem: (key: string) => data.get(key) ?? null,
        setItem: (key: string, value: string) => void data.set(key, value),
      },
    };
  };

  it("写进去再读出来", () => {
    const env = memory();
    const remembered = rememberLevel(
      rememberPick(EMPTY_SELECTION, { agentId: "pi", modelId: "smart" }),
      { agentId: "pi", modelId: "smart" },
      "high",
    );
    writeRemembered(remembered, env);
    expect(readRemembered(env)).toEqual(remembered);
  });

  it("旧版本只记了 Provider:接着用", () => {
    expect(readRemembered(memory({ "zulv.agent.last": "codex" }))).toEqual({
      ...EMPTY_SELECTION,
      agentId: "codex",
    });
  });

  it("坏数据按没记过算,字段各自校验", () => {
    expect(readRemembered(memory({ [SELECTION_KEY]: "{oops" }))).toEqual(EMPTY_SELECTION);
    expect(
      parseRemembered({
        agentId: 3,
        models: { pi: "smart", bad: 1, none: null },
        levels: { a: "high", b: 2 },
        contexts: { a: 200_000, b: "x" },
        runtimeMode: "yolo",
      }),
    ).toEqual({
      runtimeMode: null,
      agentId: null,
      models: { pi: "smart", none: null },
      levels: { a: "high" },
      contexts: { a: 200_000 },
    });
    expect(readRemembered(null)).toEqual(EMPTY_SELECTION);
  });
});
