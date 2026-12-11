import { describe, expect, it } from "vite-plus/test";
import { MAX_REMEMBERED_DRAFTS, parseDrafts, withDraft } from "./composerDrafts.ts";

describe("parseDrafts", () => {
  it("drops malformed entries", () => {
    expect(
      parseDrafts({
        a: { text: "hi", at: 3 },
        b: { text: "", at: 1 },
        c: { text: 5, at: 1 },
        d: null,
        e: { text: "no time" },
      }),
    ).toEqual({ a: { text: "hi", at: 3 }, e: { text: "no time", at: 0 } });
  });

  it("returns empty for non-objects", () => {
    expect(parseDrafts(null)).toEqual({});
    expect(parseDrafts([1])).toEqual({});
    expect(parseDrafts("x")).toEqual({});
  });
});

describe("withDraft", () => {
  it("sets and removes a draft", () => {
    const one = withDraft({}, "k", "hello", 1);
    expect(one).toEqual({ k: { text: "hello", at: 1 } });
    expect(withDraft(one, "k", "  \n", 2)).toEqual({});
  });

  it("keeps only the most recent drafts", () => {
    let drafts = {};
    for (let i = 0; i < MAX_REMEMBERED_DRAFTS + 5; i++) drafts = withDraft(drafts, `k${i}`, "x", i);
    expect(Object.keys(drafts)).toHaveLength(MAX_REMEMBERED_DRAFTS);
    expect(drafts).not.toHaveProperty("k0");
    expect(drafts).toHaveProperty(`k${MAX_REMEMBERED_DRAFTS + 4}`);
  });
});
