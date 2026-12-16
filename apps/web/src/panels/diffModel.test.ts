import { describe, expect, it } from "vite-plus/test";
import {
  applyMarks,
  buildTreeRows,
  commentTarget,
  formatReview,
  highlightDiffLines,
  intralineMarks,
  intralineRanges,
  missingFiles,
  parsePatch,
  splitHighlightedLines,
  toSplitRows,
} from "./diffModel.ts";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 111..222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@
 keep
-old
+new
 tail
diff --git a/b.txt b/b.txt
new file mode 100644
index 0000000..333
--- /dev/null
+++ b/b.txt
@@ -0,0 +1,2 @@
+one
+two
`;

describe("parsePatch", () => {
  it("splits files, counts changes and numbers lines", () => {
    const [a, b] = parsePatch(PATCH);
    expect(a).toMatchObject({
      path: "src/a.ts",
      status: "modified",
      additions: 1,
      deletions: 1,
    });
    expect(a!.lines.map((line) => [line.kind, line.oldNo, line.newNo, line.hunk])).toEqual([
      ["hunk", null, null, 0],
      ["ctx", 1, 1, null],
      ["del", 2, null, null],
      ["add", null, 2, null],
      ["ctx", 3, 3, null],
    ]);
    expect(b).toMatchObject({ path: "b.txt", status: "added", additions: 2, deletions: 0 });
    expect(b!.lines.map((line) => line.kind)).toEqual(["meta", "hunk", "add", "add"]);
  });

  it("returns nothing for an empty patch", () => {
    expect(parsePatch("")).toEqual([]);
  });

  it("recognises renames, deletions and binary files", () => {
    const [renamed, removed, binary] = parsePatch(`diff --git a/old name.ts b/new name.ts
similarity index 90%
rename from old name.ts
rename to new name.ts
index 1..2 100644
--- a/old name.ts
+++ b/new name.ts
@@ -1 +1 @@
-a
+b
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 1..0
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/img.png b/img.png
index 1..2 100644
Binary files a/img.png and b/img.png differ
`);
    expect(renamed).toMatchObject({
      path: "new name.ts",
      oldPath: "old name.ts",
      status: "renamed",
    });
    expect(renamed!.lines.map((line) => line.kind)).toEqual(["hunk", "del", "add"]);
    expect(removed).toMatchObject({ path: "gone.txt", status: "deleted", deletions: 1 });
    expect(binary).toMatchObject({ path: "img.png", binary: true });
  });

  it("keeps a removed line that looks like a header after the first hunk", () => {
    const [file] = parsePatch(`diff --git a/q.sql b/q.sql
--- a/q.sql
+++ b/q.sql
@@ -1,2 +1 @@
--- comment
 select 1;
`);
    expect(file!.lines.map((line) => [line.kind, line.text])).toEqual([
      ["hunk", "@@ -1,2 +1 @@"],
      ["del", "-- comment"],
      ["ctx", "select 1;"],
    ]);
  });
});

describe("toSplitRows", () => {
  it("pairs removed and added lines and leaves the surplus side empty", () => {
    const [file] = parsePatch(`diff --git a/a b/a
--- a/a
+++ b/a
@@ -1,4 +1,4 @@
 keep
-x1
-x2
-x3
+y1
+y2
 tail
`);
    const rows = toSplitRows(file!.lines);
    expect(
      rows.map((row) =>
        row.kind === "full" ? "full" : `${row.left?.text ?? "_"}|${row.right?.text ?? "_"}`,
      ),
    ).toEqual(["full", "keep|keep", "x1|y1", "x2|y2", "x3|_", "tail|tail"]);
  });
});

describe("splitHighlightedLines", () => {
  it("keeps tags balanced on every line, reopening spans that cross a newline", () => {
    expect(
      splitHighlightedLines('a <span class="c">/* one\ntwo */</span> b\n<span class="k">if</span>'),
    ).toEqual([
      'a <span class="c">/* one</span>',
      '<span class="c">two */</span> b',
      '<span class="k">if</span>',
    ]);
    expect(splitHighlightedLines("")).toEqual([""]);
  });
});

describe("highlightDiffLines", () => {
  const fake = (text: string) =>
    text
      .split("\n")
      .map((line) => `<b>${line}</b>`)
      .join("\n");

  it("highlights each side of a hunk and maps the lines back", () => {
    const [file] = parsePatch(PATCH);
    const html = highlightDiffLines(file!.lines, fake);
    expect(html).toEqual([null, "<b>keep</b>", "<b>old</b>", "<b>new</b>", "<b>tail</b>"]);
  });

  it("leaves lines plain when the language is unknown or the split does not line up", () => {
    const [file] = parsePatch(PATCH);
    expect(highlightDiffLines(file!.lines, () => null).every((html) => html === null)).toBe(true);
    expect(
      highlightDiffLines(file!.lines, () => "one line only").every((html) => html === null),
    ).toBe(true);
  });
});

describe("buildTreeRows", () => {
  it("lists directories before files and compresses single-child chains", () => {
    const rows = buildTreeRows([
      "README.md",
      "src/app/deep/a.ts",
      "src/app/deep/b.ts",
      "src/util.ts",
      "docs/x/y.md",
    ]);
    expect(
      rows.map((row) => `${"  ".repeat(row.depth)}${row.name}${row.file === null ? "/" : ""}`),
    ).toEqual([
      "docs/x/",
      "  y.md",
      "src/",
      "  app/deep/",
      "    a.ts",
      "    b.ts",
      "  util.ts",
      "README.md",
    ]);
    expect(rows.find((row) => row.name === "util.ts")!.file).toBe(3);
  });
});

describe("review comments", () => {
  it("targets the old side for removed lines and the new side otherwise", () => {
    const [file] = parsePatch(PATCH);
    const targets = file!.lines.map(commentTarget);
    expect(targets).toEqual([
      null,
      { side: "new", line: 1 },
      { side: "old", line: 2 },
      { side: "new", line: 2 },
      { side: "new", line: 3 },
    ]);
  });

  it("formats comments grouped by file and ordered by line", () => {
    const text = formatReview(
      [
        {
          id: "1",
          path: "b.ts",
          side: "new",
          line: 9,
          text: "rename this",
          snippet: "const x = `a`;",
        },
        { id: "2", path: "a.ts", side: "old", line: 4, text: "why removed?\nexplain", snippet: "" },
        { id: "3", path: "a.ts", side: "new", line: 2, text: "nit", snippet: "foo()" },
      ],
      "the changes in this thread",
    );
    expect(text).toBe(
      [
        "Review comments on the changes in this thread:",
        "",
        "a.ts",
        "- line 2: nit",
        "  `foo()`",
        "- line 4 (removed): why removed?",
        "  explain",
        "",
        "b.ts",
        "- line 9: rename this",
        "  `const x = 'a';`",
      ].join("\n"),
    );
  });
});

describe("intralineRanges", () => {
  const marked = (text: string, ranges: ReadonlyArray<{ start: number; end: number }>) =>
    ranges.map((range) => text.slice(range.start, range.end));

  it("marks only the words that changed", () => {
    const oldText = "const total = price * count;";
    const newText = "const total = price * quantity + tax;";
    const pair = intralineRanges(oldText, newText)!;
    expect(marked(oldText, pair.old)).toEqual(["count"]);
    expect(marked(newText, pair.new)).toEqual(["quantity + tax"]);
  });

  it("joins neighbouring changed words and handles non-latin text", () => {
    const pair = intralineRanges("你好 世界 foo", "你好 地球 foo")!;
    expect(marked("你好 世界 foo", pair.old)).toEqual(["世界"]);
  });

  it("gives up on lines that are too different, identical in words, or huge", () => {
    expect(intralineRanges("alpha beta gamma", "x")).toBeNull();
    expect(intralineRanges("same words", "same words")).toBeNull();
    expect(intralineRanges("a ".repeat(400), "b ".repeat(400))).toBeNull();
  });
});

describe("intralineMarks", () => {
  it("pairs removed and added lines one to one and skips unpaired ones", () => {
    const [file] = parsePatch(`diff --git a/a b/a
--- a/a
+++ b/a
@@ -1,3 +1,3 @@
-let value = 1;
-only removed
+let value = 2;
 keep
`);
    const marks = intralineMarks(file!.lines);
    const [removed, , added] = file!.lines.filter(
      (line) => line.kind === "del" || line.kind === "add",
    );
    expect(marks.get(removed!)).toEqual([{ start: 12, end: 13 }]);
    expect(marks.get(added!)).toEqual([{ start: 12, end: 13 }]);
    expect(marks.size).toBe(2);
  });
});

describe("applyMarks", () => {
  it("wraps plain text ranges and counts an entity as one character", () => {
    expect(applyMarks("a &amp; b &lt; c", [{ start: 2, end: 5 }])).toBe(
      "a <mark>&amp; b</mark> &lt; c",
    );
    expect(applyMarks("abc", [])).toBe("abc");
  });

  it("closes and reopens the mark around highlight.js tags so the nesting stays valid", () => {
    const html = 'let <span class="k">value</span> = 1';
    const out = applyMarks(html, [{ start: 2, end: 9 }]);
    expect(out).toBe('le<mark>t </mark><span class="k"><mark>value</mark></span> = 1');
    // 去掉标签后文本不变,标签仍然配平
    expect(out.replace(/<[^>]+>/g, "")).toBe("let value = 1");
    expect(out.match(/<mark>/g)!.length).toBe(out.match(/<\/mark>/g)!.length);
    expect(out.replace(/<\/?mark>/g, "")).toBe(html);
  });
});

describe("missingFiles", () => {
  const patch = (...paths: string[]) =>
    parsePatch(
      paths
        .map((p) => `diff --git a/${p} b/${p}\n--- a/${p}\n+++ b/${p}\n@@ -1 +1 @@\n-a\n+b\n`)
        .join(""),
    );

  it("treats the last parsed file as cut off and returns everything after it", () => {
    const parsed = patch("a.ts", "b.ts");
    const list = ["a.ts", "b.ts", "c.ts", "d.ts"].map((path) => ({ path }));
    expect(missingFiles(parsed, list)).toEqual(["b.ts", "c.ts", "d.ts"]);
  });

  it("does not refetch the old path of a rename that was received whole", () => {
    const parsed = parsePatch(`diff --git a/old.ts b/new.ts
similarity index 90%
rename from old.ts
rename to new.ts
--- a/old.ts
+++ b/new.ts
@@ -1 +1 @@
-a
+b
diff --git a/z.ts b/z.ts
--- a/z.ts
+++ b/z.ts
@@ -1 +1 @@
-a
+b
`);
    const list = ["old.ts", "new.ts", "z.ts", "later.ts"].map((path) => ({ path }));
    expect(missingFiles(parsed, list)).toEqual(["z.ts", "later.ts"]);
  });

  it("returns the whole list when nothing could be parsed", () => {
    expect(missingFiles([], [{ path: "a" }])).toEqual(["a"]);
  });
});
