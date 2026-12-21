import { describe, expect, it } from "vite-plus/test";
import { detectComposerTrigger } from "./composerTrigger.ts";
import { buildSlashItems, searchSlashItems } from "./slashCommands.ts";

const labels = { model: "Switch model", compact: "Compact", agentCommand: "Run command" };
const agent = [
  { name: "review", description: "Review the changes", input: { hint: "focus" } },
  { name: "init" },
  { name: "deploy", input: { hint: "env" } },
  { name: "compact", description: "agent's own compact", input: {} },
  { name: "skill:model-check", input: {} },
];
const build = (draft: string, cursor = draft.length, compact = true) =>
  buildSlashItems({
    trigger: detectComposerTrigger(draft, cursor)!,
    draft,
    model: true,
    compact,
    agent,
    labels,
  });

describe("buildSlashItems", () => {
  it("消息开头:zulv 的在前,agent 的在后,agent 自己的 compact 不列出;没说明的用兜底文案", () => {
    expect(build("/").map((item) => [item.id, item.description])).toEqual([
      ["zulv:model", "Switch model"],
      ["zulv:compact", "Compact"],
      ["agent:review", "Review the changes"],
      ["agent:init", "Run command"],
      ["agent:deploy", "Run command"],
      ["agent:skill:model-check", "Run command"],
    ]);
  });

  it("agent 命令按来源分组:扩展、提示词模板、技能,没有来源的在最后,组内保持原来的顺序", () => {
    const items = buildSlashItems({
      trigger: detectComposerTrigger("/", 1)!,
      draft: "/",
      model: false,
      compact: false,
      agent: [
        { name: "skill:a", source: "skill" },
        { name: "plain" },
        { name: "p1", source: "prompt", scope: "project" },
        { name: "e1", source: "extension" },
        { name: "skill:b", source: "skill", scope: "user" },
        { name: "e2", source: "extension" },
      ],
      labels,
    });
    expect(items.map((item) => item.name)).toEqual([
      "e1",
      "e2",
      "p1",
      "skill:a",
      "skill:b",
      "plain",
    ]);
    expect(items.find((item) => item.name === "p1")).toMatchObject({
      source: "prompt",
      scope: "project",
    });
  });

  it("agent 命令带上参数提示,空提示不带", () => {
    const hints = build("/").flatMap((item) =>
      item.kind === "agent" ? [[item.name, "hint" in item ? item.hint : undefined]] : [],
    );
    expect(hints).toEqual([
      ["review", "focus"],
      ["init", undefined],
      ["deploy", "env"],
      ["skill:model-check", undefined],
    ]);
  });

  it("不在开头只剩 /model;草稿里还有别的字或不能压缩时没有 /compact", () => {
    expect(build("please /").map((item) => item.id)).toEqual(["zulv:model"]);
    expect(build("/ tail", 1).map((item) => item.id)).not.toContain("zulv:compact");
    expect(build("/", 1, false).map((item) => item.id)).not.toContain("zulv:compact");
  });
});

describe("buildSlashItems: /plan", () => {
  const withPlan = (draft: string, plan: boolean) =>
    buildSlashItems({
      trigger: detectComposerTrigger(draft, 1)!,
      draft,
      model: false,
      compact: false,
      plan,
      agent: [...agent, { name: "plan", description: "agent's plan" }],
      labels: { ...labels, plan: "Plan mode" },
    });

  it("只在消息开头列出,后面有字也列;agent 自己的 plan 不列出", () => {
    expect(withPlan("/ do it", true).map((item) => item.id)).toEqual([
      "zulv:plan",
      "agent:review",
      "agent:init",
      "agent:deploy",
      "agent:skill:model-check",
    ]);
  });

  it("Provider 没有计划模式时不列 /plan,agent 自己的 plan 照常列出", () => {
    const ids = withPlan("/", false).map((item) => item.id);
    expect(ids).not.toContain("zulv:plan");
    expect(ids).toContain("agent:plan");
  });
});

describe("searchSlashItems", () => {
  const items = build("/");
  const names = (query: string) => searchSlashItems(items, query).map((item) => item.name);

  it("名字相等 > 开头 > 词边界 > 包含 > 说明 > 子序列", () => {
    expect(names("model")).toEqual(["model", "skill:model-check"]);
    expect(names("rev")).toEqual(["review"]);
    expect(names("changes")).toEqual(["review"]);
    expect(names("dpl")).toEqual(["deploy"]);
    expect(names("zzz")).toEqual([]);
  });

  it("参数提示里的词也能搜到(搜 ultracode 找到 /effort),但排在名字和说明匹配之后", () => {
    const effort = {
      id: "agent:effort",
      kind: "agent" as const,
      name: "effort",
      description: "Set effort level",
      hint: "<low|high|ultracode [on|off]>",
    };
    expect(searchSlashItems([effort], "ultracode").map((item) => item.name)).toEqual(["effort"]);
    expect(searchSlashItems([effort], "off").map((item) => item.name)).toEqual(["effort"]);
    const named = {
      id: "agent:ultracode",
      kind: "agent" as const,
      name: "ultracode",
      description: "Set effort level",
    };
    expect(searchSlashItems([effort, named], "ultracode").map((item) => item.name)).toEqual([
      "ultracode",
      "effort",
    ]);
  });

  it("空查询保持原来的顺序", () => {
    expect(searchSlashItems(items, "")).toEqual(items);
  });
});
