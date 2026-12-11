import { describe, expect, it } from "vite-plus/test";
import {
  activeSlashItemId,
  buildSlashItems,
  detectSlashTrigger,
  replaceSlashTrigger,
  searchSlashItems,
  type SlashItem,
} from "./slashCommands.ts";

describe("detectSlashTrigger", () => {
  it("光标所在的 /xxx 词,在草稿任何位置都算", () => {
    expect(detectSlashTrigger("/", 1)).toEqual({ query: "", rangeStart: 0, rangeEnd: 1 });
    expect(detectSlashTrigger("/rev", 4)).toEqual({ query: "rev", rangeStart: 0, rangeEnd: 4 });
    expect(detectSlashTrigger("hi /mo", 6)).toEqual({ query: "mo", rangeStart: 3, rangeEnd: 6 });
    expect(detectSlashTrigger("a\n/skill:x", 10)).toEqual({
      query: "skill:x",
      rangeStart: 2,
      rangeEnd: 10,
    });
    // 只看光标前面的部分
    expect(detectSlashTrigger("/review", 3)).toEqual({ query: "re", rangeStart: 0, rangeEnd: 3 });
  });

  it("不在 / 词里、或是路径时不算", () => {
    expect(detectSlashTrigger("/review ", 8)).toBeNull();
    expect(detectSlashTrigger("hello", 5)).toBeNull();
    expect(detectSlashTrigger("a/b", 3)).toBeNull();
    expect(detectSlashTrigger("/usr/bin", 4)).toBeNull();
    expect(detectSlashTrigger("/usr/bin", 8)).toBeNull();
    expect(detectSlashTrigger("", 0)).toBeNull();
  });
});

describe("replaceSlashTrigger", () => {
  it("换掉触发词,以空格结尾时吞掉后面紧跟的一个空格", () => {
    const at = (text: string, cursor: number) => detectSlashTrigger(text, cursor)!;
    expect(replaceSlashTrigger("/re", at("/re", 3), "/review ")).toEqual({
      text: "/review ",
      cursor: 8,
    });
    expect(replaceSlashTrigger("/re tail", at("/re tail", 3), "/review ")).toEqual({
      text: "/review tail",
      cursor: 8,
    });
    expect(replaceSlashTrigger("fix /mo now", at("fix /mo now", 7), "")).toEqual({
      text: "fix  now",
      cursor: 4,
    });
  });
});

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
    trigger: detectSlashTrigger(draft, cursor)!,
    draft,
    model: true,
    compact,
    agent,
    labels,
  });

describe("buildSlashItems", () => {
  it("消息开头:zulv 的在前,agent 的在后,agent 自己的 compact 不列出;没说明的用参数提示或兜底文案", () => {
    expect(build("/").map((item) => [item.id, item.description])).toEqual([
      ["zulv:model", "Switch model"],
      ["zulv:compact", "Compact"],
      ["agent:review", "Review the changes"],
      ["agent:init", "Run command"],
      ["agent:deploy", "env"],
      ["agent:skill:model-check", "Run command"],
    ]);
  });

  it("不在开头只剩 /model;草稿里还有别的字或不能压缩时没有 /compact", () => {
    expect(build("please /").map((item) => item.id)).toEqual(["zulv:model"]);
    expect(build("/ tail", 1).map((item) => item.id)).not.toContain("zulv:compact");
    expect(build("/", 1, false).map((item) => item.id)).not.toContain("zulv:compact");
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

  it("空查询保持原来的顺序", () => {
    expect(searchSlashItems(items, "")).toEqual(items);
  });
});

describe("activeSlashItemId", () => {
  const items: SlashItem[] = searchSlashItems(build("/"), "");
  it("同一个查询下留着用户移过去的那项,否则是第一项", () => {
    expect(activeSlashItemId({ items, highlighted: null, query: "" })).toBe("zulv:model");
    expect(
      activeSlashItemId({ items, highlighted: { id: "agent:init", query: "" }, query: "" }),
    ).toBe("agent:init");
    expect(
      activeSlashItemId({ items, highlighted: { id: "agent:init", query: "" }, query: "i" }),
    ).toBe("zulv:model");
    expect(
      activeSlashItemId({ items: [], highlighted: { id: "agent:init", query: "" }, query: "" }),
    ).toBeNull();
  });
});
