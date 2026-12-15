import type { AgentInfo, AgentList } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  centeredScrollTop,
  compactAccountLabel,
  FAVORITES_TAB,
  groupHeadings,
  groupSidebarAgents,
  initialTab,
  pickGroupAgent,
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

  it("groups multi-account providers, picks active/usable member, and searches by account email", () => {
    const multi: AgentList = {
      agents: [
        agent("codex", {
          name: "Codex",
          source: "builtin",
          builtin: true,
          account: { label: "personal@gmail.com", detail: "plus" },
          models: [{ id: "gpt-5", name: "GPT-5" }],
        }),
        agent("pi", { name: "pi", source: "builtin", builtin: true }),
        agent("codex_work", {
          name: "Codex",
          source: "builtin",
          base: "codex",
          account: { label: "work@corp.com", detail: "team" },
          models: [{ id: "gpt-5", name: "GPT-5" }],
        }),
      ],
      defaultAgentId: "codex",
    };

    const groups = groupSidebarAgents(multi, "codex_work");
    expect(groups.map((g) => g.key)).toEqual(["builtin:codex", "builtin:pi"]);
    expect(groups[0]!.agents.map((a) => a.id)).toEqual(["codex", "codex_work"]);
    expect(pickGroupAgent(groups[0]!, "codex_work").id).toBe("codex_work");
    expect(pickGroupAgent(groups[0]!, "pi").id).toBe("codex");

    // 两个实例同名时自动用账号邮箱区分
    expect(compactAccountLabel(groups[0]!.agents[0]!, groups[0]!.agents)).toBe(
      "personal@gmail.com",
    );
    expect(compactAccountLabel(groups[0]!.agents[1]!, groups[0]!.agents)).toBe("work@corp.com");

    // 搜索支持按账号邮箱和套餐筛选
    expect(searchRows(multi, "corp.com gpt", null, "Default").map((r) => r.agentId)).toEqual([
      "codex_work",
    ]);
    expect(searchRows(multi, "team", null, "Default").map((r) => r.agentId)).toEqual([
      "codex_work",
      "codex_work",
    ]);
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

describe("groupHeadings", () => {
  const grouped = list.agents[0]!;
  const rowsOf = (models: AgentInfo["models"]) =>
    tabRows({ ...list, agents: [{ ...grouped, models }] }, grouped.id);

  it("puts a heading before each run of models in the same group, skipping the default row", () => {
    const rows = rowsOf([
      { id: "a", name: "A", group: "Anthropic" },
      { id: "b", name: "B", group: "Anthropic" },
      { id: "c", name: "C", group: "OpenAI" },
      { id: "d", name: "D" },
    ]);
    const headings = groupHeadings(rows, "Other");
    expect([...headings.values()]).toEqual(["Anthropic", "OpenAI", "Other"]);
    expect(headings.has(rows[0]!.key)).toBe(false);
    expect(headings.get(rows[1]!.key)).toBe("Anthropic");
    expect(headings.get(rows[3]!.key)).toBe("OpenAI");
  });

  it("adds no headings when no model is grouped", () => {
    expect(groupHeadings(rowsOf([{ id: "a", name: "A" }]), "Other").size).toBe(0);
  });
});

describe("Fusion rows", () => {
  const fusion = (main: string, sidekick: string): AgentInfo["models"][number] => ({
    id: `fusion-${main}-${sidekick}`.toLowerCase(),
    name: `Fusion (${main} + ${sidekick})`,
    group: "Cognition",
    fusion: { main, sidekick },
  });
  // 和服务端排好的一样:同组的在一起,Fusion 夹在 Cognition 自己的模型中间
  const devin = agent("devin", {
    models: [
      { id: "adaptive", name: "Adaptive", group: "Cognition" },
      fusion("Claude Opus", "SWE-2"),
      fusion("Claude Opus", "GLM"),
      fusion("GPT Sol", "SWE-2"),
      { id: "swe-1-6", name: "SWE-1.6", group: "Cognition" },
      { id: "claude-opus", name: "Claude Opus", group: "Anthropic" },
    ],
    favoriteModels: ["fusion-claude opus-glm"],
  });
  const withDevin: AgentList = { agents: [devin, agent("pi")], defaultAgentId: "devin" };

  it("folds every combination of a provider into one row, at the end of their group", () => {
    const rows = tabRows(withDevin, "devin");
    expect(rows.map((row) => row.name ?? "(default)")).toEqual([
      "(default)",
      "Adaptive",
      "SWE-1.6",
      "Fusion",
      "Claude Opus",
    ]);
    const row = rows[3]!;
    expect(row.fusion?.map((combo) => combo.id)).toEqual([
      "fusion-claude opus-swe-2",
      "fusion-claude opus-glm",
      "fusion-gpt sol-swe-2",
    ]);
    expect(row.agentId).toBe("devin");
    expect(row.key).not.toBe(rows[1]!.key);
  });

  it("puts the row where the first combination was when nothing else shares its group", () => {
    const only = agent("devin", {
      models: [
        { id: "claude-opus", name: "Claude Opus", group: "Anthropic" },
        { ...fusion("A", "x"), group: "Fusion" },
        { ...fusion("A", "y"), group: "Fusion" },
        { id: "gpt", name: "GPT", group: "OpenAI" },
      ],
    });
    const rows = tabRows({ agents: [only], defaultAgentId: "devin" }, "devin");
    expect(rows.map((row) => row.name ?? "(default)")).toEqual([
      "(default)",
      "Claude Opus",
      "Fusion",
      "GPT",
    ]);
  });

  it("leaves providers without Fusion untouched, and lists favorited combinations on their own", () => {
    expect(tabRows(withDevin, "pi")).toHaveLength(1);
    expect(tabRows(withDevin, FAVORITES_TAB).map((row) => row.modelId)).toEqual([
      "fusion-claude opus-glm",
    ]);
    expect(tabRows(withDevin, FAVORITES_TAB)[0]!.fusion).toBeUndefined();
  });

  it("puts the folded row under its group's heading instead of a heading of its own", () => {
    const rows = tabRows(withDevin, "devin");
    const headings = groupHeadings(rows, "Other");
    expect([...headings.values()]).toEqual(["Cognition", "Anthropic"]);
    expect(headings.has(rows[3]!.key)).toBe(false);
  });

  it("shows a single Fusion row in search when a combination matches, never the combinations", () => {
    const names = (query: string) =>
      searchRows(withDevin, query, null, "Default").map((row) => row.name);
    expect(names("opus")).toEqual(["Claude Opus", "Fusion"]);
    expect(names("fusion")).toEqual(["Fusion"]);
    expect(names("glm opus")).toEqual(["Fusion"]);
    expect(names("adaptive")).toEqual(["Adaptive"]);
    expect(names("nothing")).toEqual([]);
  });
});
