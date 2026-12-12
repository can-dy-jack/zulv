import type { AgentInfo, AgentList } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  centeredScrollTop,
  FAVORITES_TAB,
  initialTab,
  searchRows,
  sidebarAgents,
  tabRows,
} from "./providerPicker.ts";

const agent = (id: string, overrides: Partial<AgentInfo> = {}): AgentInfo => ({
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
  ...overrides,
});

const list: AgentList = {
  agents: [
    agent("pi", {
      models: [
        { id: "anthropic/sonnet", name: "Sonnet" },
        { id: "openai/gpt", name: "GPT" },
      ],
      favoriteModels: ["openai/gpt"],
    }),
    agent("opencode", {
      installed: false,
      status: "error",
      models: [{ id: "x", name: "X" }],
      favoriteModels: ["x"],
    }),
    agent("off", { enabled: false, models: [{ id: "y", name: "Sonnet Off" }] }),
  ],
  defaultAgentId: "pi",
};

describe("provider picker", () => {
  it("lists turned-on providers in the sidebar, plus the current one even when turned off", () => {
    expect(sidebarAgents(list, "pi").map((a) => a.id)).toEqual(["pi", "opencode"]);
    expect(sidebarAgents(list, "off").map((a) => a.id)).toEqual(["pi", "opencode", "off"]);
  });

  it("puts the provider's default first, then its models", () => {
    expect(tabRows(list, "pi").map((row) => row.modelId)).toEqual([
      null,
      "anthropic/sonnet",
      "openai/gpt",
    ]);
    expect(tabRows(list, "nope")).toEqual([]);
  });

  it("shows only usable favorites, and opens on the current provider (falling back to default)", () => {
    expect(tabRows(list, FAVORITES_TAB).map((row) => row.modelId)).toEqual(["openai/gpt"]);
    // 即使有收藏,打开时也停在当前选中的供应商,不跳去收藏页
    expect(initialTab(list, "opencode")).toBe("opencode");
    expect(initialTab(list, "off")).toBe("off");
    expect(initialTab(list, null)).toBe("pi");
    expect(initialTab(list, "missing")).toBe("pi");
  });

  it("searches usable providers by model name, id and provider name", () => {
    expect(searchRows(list, "sonnet", null, "Default").map((row) => row.modelId)).toEqual([
      "anthropic/sonnet",
    ]);
    expect(searchRows(list, "sonnet", "off", "Default").map((row) => row.modelId)).toEqual([
      "anthropic/sonnet",
      "y",
    ]);
    expect(searchRows(list, "pi default", null, "Default").map((row) => row.key)).toEqual([
      "pi\u0000",
    ]);
    expect(searchRows(list, "  ", null, "Default")).toEqual([]);
  });

  it("centers a target item within a scroll container and compensates for popover scale", () => {
    // 常规 1:1 居中
    expect(
      centeredScrollTop({
        containerTop: 100,
        containerHeight: 300,
        clientHeight: 300,
        scrollHeight: 1200,
        scrollTop: 0,
        targetTop: 700,
        targetHeight: 30,
      }),
    ).toBe(465);
    // 进场缩放 0.96 时算出的 scrollTop 一致
    expect(
      centeredScrollTop({
        containerTop: 100,
        containerHeight: 300 * 0.96,
        clientHeight: 300,
        scrollHeight: 1200,
        scrollTop: 0,
        targetTop: 100 + 600 * 0.96,
        targetHeight: 30 * 0.96,
      }),
    ).toBeCloseTo(465, 5);
    // 顶部和底部夹紧在 [0, scrollHeight - clientHeight]
    expect(
      centeredScrollTop({
        containerTop: 0,
        containerHeight: 300,
        clientHeight: 300,
        scrollHeight: 1200,
        scrollTop: 0,
        targetTop: 10,
        targetHeight: 30,
      }),
    ).toBe(0);
    expect(
      centeredScrollTop({
        containerTop: 0,
        containerHeight: 300,
        clientHeight: 300,
        scrollHeight: 1200,
        scrollTop: 0,
        targetTop: 1170,
        targetHeight: 30,
      }),
    ).toBe(900);
  });
});
