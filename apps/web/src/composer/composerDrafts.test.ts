import { describe, expect, it } from "vite-plus/test";
import { MAX_REMEMBERED_DRAFTS, parseDrafts, rewindDraftKey, withDraft } from "./composerDrafts.ts";
import { MAX_PERSISTED_PASTE_CHARS } from "./pastedText.ts";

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

describe("drafts with collapsed pastes", () => {
  const paste = { id: 1, token: "[P #1]", text: "a\nb\nc" };

  it("keeps only the pastes whose placeholder is still in the text", () => {
    expect(withDraft({}, "k", "see [P #1]", 1, [paste]).k?.pastes).toEqual([paste]);
    expect(withDraft({}, "k", "no placeholder", 1, [paste]).k).toEqual({
      text: "no placeholder",
      at: 1,
    });
  });

  it("does not persist a draft whose pastes are too big for localStorage", () => {
    const big = { ...paste, text: "x".repeat(MAX_PERSISTED_PASTE_CHARS + 1) };
    expect(withDraft({}, "k", "see [P #1]", 1, [big])).toEqual({});
  });

  it("parses stored pastes and drops stale ones", () => {
    const parsed = parseDrafts({
      k: { text: "see [P #1]", at: 1, pastes: [paste, { id: 2, token: "[gone]", text: "x" }] },
    });
    expect(parsed.k?.pastes).toEqual([paste]);
  });
});

describe("rewindDraftKey", () => {
  it("gives each rewind its own slot next to the normal draft", () => {
    expect(rewindDraftKey("thread:a", "1")).not.toBe(rewindDraftKey("thread:a", "2"));
    expect(rewindDraftKey("thread:a", "1")).not.toBe("thread:a");
  });
});

describe("goal flag", () => {
  it("is kept with the draft text and dropped with it", () => {
    const stored = withDraft({}, "k", "ship it", 1, [], true);
    expect(parseDrafts(JSON.parse(JSON.stringify(stored)))["k"]?.goal).toBe(true);
    expect(withDraft(stored, "k", "ship it", 2)["k"]?.goal).toBeUndefined();
    expect(withDraft(stored, "k", "", 2, [], true)["k"]).toBeUndefined();
  });
});
