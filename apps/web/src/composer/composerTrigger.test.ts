import { describe, expect, it } from "vite-plus/test";
import {
  activeMenuItemId,
  detectComposerTrigger,
  insertComposerTrigger,
  isSameComposerTrigger,
  replaceComposerTrigger,
} from "./composerTrigger.ts";

describe("detectComposerTrigger", () => {
  it("光标所在的 /xxx、@xxx 词,在草稿任何位置都算", () => {
    expect(detectComposerTrigger("/", 1)).toEqual({
      kind: "slash",
      query: "",
      rangeStart: 0,
      rangeEnd: 1,
    });
    expect(detectComposerTrigger("hi /mo", 6)).toMatchObject({
      kind: "slash",
      query: "mo",
      rangeStart: 3,
    });
    expect(detectComposerTrigger("a\n/skill:x", 10)).toMatchObject({
      query: "skill:x",
      rangeStart: 2,
    });
    expect(detectComposerTrigger("/review", 3)).toMatchObject({ query: "re", rangeEnd: 3 });
    expect(detectComposerTrigger("看 @src/comp", 11)).toEqual({
      kind: "mention",
      query: "src/comp",
      rangeStart: 2,
      rangeEnd: 11,
    });
    expect(detectComposerTrigger("@", 1)).toMatchObject({ kind: "mention", query: "" });
  });

  it("不在触发词里、/ 词是路径、@ 不在词首时不算", () => {
    expect(detectComposerTrigger("/review ", 8)).toBeNull();
    expect(detectComposerTrigger("hello", 5)).toBeNull();
    expect(detectComposerTrigger("a/b", 3)).toBeNull();
    expect(detectComposerTrigger("/usr/bin", 4)).toBeNull();
    expect(detectComposerTrigger("me@example.com", 14)).toBeNull();
    expect(detectComposerTrigger("", 0)).toBeNull();
  });

  it("同一个触发词 = 种类和位置相同", () => {
    const a = detectComposerTrigger("@ab", 2);
    expect(isSameComposerTrigger(a, detectComposerTrigger("@abc", 4))).toBe(true);
    expect(isSameComposerTrigger(a, detectComposerTrigger("/ab", 2))).toBe(false);
    expect(isSameComposerTrigger(a, null)).toBe(false);
  });
});

describe("insertComposerTrigger", () => {
  it("光标处在词首时直接插入,紧接着就能弹出对应列表", () => {
    expect(insertComposerTrigger("", 0, 0, "mention")).toEqual({ text: "@", cursor: 1 });
    expect(insertComposerTrigger("看 ", 2, 2, "mention")).toEqual({ text: "看 @", cursor: 3 });
    expect(insertComposerTrigger("", 0, 0, "slash")).toEqual({ text: "/", cursor: 1 });
    const inserted = insertComposerTrigger("看 ", 2, 2, "slash");
    expect(detectComposerTrigger(inserted.text, inserted.cursor)).toEqual({
      kind: "slash",
      query: "",
      rangeStart: 2,
      rangeEnd: 3,
    });
  });

  it("前一个字符不是空白时先补一个空格;替换选中的内容", () => {
    expect(insertComposerTrigger("abc", 3, 3, "slash")).toEqual({
      text: "abc /",
      cursor: 5,
    });
    expect(insertComposerTrigger("看 abc", 2, 5, "mention")).toEqual({
      text: "看 @",
      cursor: 3,
    });
  });
});

describe("replaceComposerTrigger", () => {
  it("换掉触发词,以空格结尾时吞掉后面紧跟的一个空格", () => {
    const at = (text: string, cursor: number) => detectComposerTrigger(text, cursor)!;
    expect(replaceComposerTrigger("/re", at("/re", 3), "/review ")).toEqual({
      text: "/review ",
      cursor: 8,
    });
    expect(replaceComposerTrigger("/re tail", at("/re tail", 3), "/review ")).toEqual({
      text: "/review tail",
      cursor: 8,
    });
    expect(replaceComposerTrigger("fix /mo now", at("fix /mo now", 7), "")).toEqual({
      text: "fix  now",
      cursor: 4,
    });
    expect(replaceComposerTrigger("看 @co", at("看 @co", 5), "@src/core.ts ")).toEqual({
      text: "看 @src/core.ts ",
      cursor: 15,
    });
  });
});

describe("activeMenuItemId", () => {
  const items = [{ id: "a" }, { id: "b" }];
  it("同一个查询下留着用户移过去的那项,否则是第一项", () => {
    expect(activeMenuItemId({ items, highlighted: null, query: "slash:" })).toBe("a");
    expect(
      activeMenuItemId({ items, highlighted: { id: "b", query: "slash:" }, query: "slash:" }),
    ).toBe("b");
    expect(
      activeMenuItemId({ items, highlighted: { id: "b", query: "slash:" }, query: "slash:x" }),
    ).toBe("a");
    expect(activeMenuItemId({ items: [], highlighted: null, query: "" })).toBeNull();
  });
});
