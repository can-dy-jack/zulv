import { describe, expect, it } from "vite-plus/test";
import {
  expandOne,
  expandPastes,
  insertToken,
  lineCount,
  livePastes,
  nextPasteId,
  parsePastes,
  pastePreview,
  removeTokenAt,
  shouldCollapse,
  type Paste,
} from "./pastedText.ts";

const paste = (id: number, text = "a\nb\nc"): Paste => ({ id, token: `[Pasted #${id} · 3]`, text });

describe("shouldCollapse", () => {
  it("collapses 3+ lines or 500+ chars, keeps short text inline", () => {
    expect(shouldCollapse("one line")).toBe(false);
    expect(shouldCollapse("a\nb")).toBe(false);
    expect(shouldCollapse("a\nb\n")).toBe(false);
    expect(shouldCollapse("a\nb\nc")).toBe(true);
    expect(shouldCollapse("a\r\nb\r\nc")).toBe(true);
    expect(shouldCollapse("x".repeat(499))).toBe(false);
    expect(shouldCollapse("x".repeat(500))).toBe(true);
  });

  it("ignores trailing blank lines when counting", () => {
    expect(lineCount("a\nb\nc\n\n\n")).toBe(3);
    expect(lineCount("a")).toBe(1);
  });
});

describe("insertToken", () => {
  it("replaces the selection and puts the cursor after the token", () => {
    expect(insertToken("hello world", 6, 11, "[T]")).toEqual({ text: "hello [T]", cursor: 9 });
    expect(insertToken("ab", 1, 1, "[T]")).toEqual({ text: "a[T]b", cursor: 4 });
  });
});

describe("expandPastes", () => {
  it("swaps placeholders for the original text, in place", () => {
    const one = paste(1, "ERR 1\nERR 2\nERR 3");
    expect(expandPastes(`why: ${one.token} thanks`, [one])).toBe("why: ERR 1\nERR 2\nERR 3 thanks");
  });

  it("does not expand placeholders that were typed inside a pasted block", () => {
    const one = paste(1, "see [Pasted #2 · 3]");
    const two = paste(2, "SECOND");
    expect(expandPastes(`${one.token} ${two.token}`, [one, two])).toBe(
      "see [Pasted #2 · 3] SECOND",
    );
  });

  it("keeps `$` sequences in the pasted text literally", () => {
    const one = paste(1, "cost $& $1 $$");
    expect(expandPastes(one.token, [one])).toBe("cost $& $1 $$");
  });

  it("ignores pastes whose placeholder was deleted", () => {
    expect(expandPastes("plain", [paste(1)])).toBe("plain");
    expect(livePastes("plain", [paste(1)])).toEqual([]);
  });
});

describe("expandOne", () => {
  it("expands one placeholder and shifts a cursor that was after it", () => {
    const one = paste(1, "0123456789");
    const draft = `A${one.token}B`;
    const end = 1 + one.token.length;
    expect(expandOne(draft, one, end + 1)).toEqual({
      text: "A0123456789B",
      cursor: 1 + 10 + 1,
    });
    expect(expandOne(draft, one, 0).cursor).toBe(0);
  });
});

describe("removeTokenAt", () => {
  const one = paste(1);
  const draft = `x${one.token}y`;
  const end = 1 + one.token.length;

  it("backspace right after the token removes it whole", () => {
    expect(removeTokenAt(draft, [one], end, "backward")).toEqual({ text: "xy", cursor: 1 });
  });

  it("delete right before the token removes it whole", () => {
    expect(removeTokenAt(draft, [one], 1, "forward")).toEqual({ text: "xy", cursor: 1 });
  });

  it("works from inside the token, and leaves other positions alone", () => {
    expect(removeTokenAt(draft, [one], 4, "backward")?.text).toBe("xy");
    expect(removeTokenAt(draft, [one], 1, "backward")).toBeNull();
    expect(removeTokenAt(draft, [one], end, "forward")).toBeNull();
  });
});

describe("misc", () => {
  it("nextPasteId is one past the largest", () => {
    expect(nextPasteId([])).toBe(1);
    expect(nextPasteId([paste(1), paste(4)])).toBe(5);
  });

  it("pastePreview is the first non-blank line, shortened", () => {
    expect(pastePreview("\n  \n  Error: boom\nmore")).toBe("Error: boom");
    expect(pastePreview("x".repeat(100), 10)).toBe(`${"x".repeat(10)}…`);
  });

  it("parsePastes drops malformed entries", () => {
    expect(
      parsePastes([
        { id: 1, token: "[a]", text: "t" },
        { id: "2", token: "[b]", text: "t" },
        { id: 3, token: "", text: "t" },
        null,
      ]),
    ).toEqual([{ id: 1, token: "[a]", text: "t" }]);
    expect(parsePastes("nope")).toEqual([]);
  });
});
