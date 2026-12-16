import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { parsePatch } from "./diffModel.ts";
import { DiffBody, preloadHighlighter } from "./DiffView.tsx";
import type { ReviewApi } from "./useReview.ts";

const PATCH = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,3 +1,3 @@ fn
 keep
-old
+new
 tail
`;

const review: ReviewApi = {
  comments: [{ id: "1", path: "a.ts", side: "new", line: 2, text: "why this?", snippet: "new" }],
  add: () => {},
  remove: () => {},
  clear: () => {},
  send: () => {},
};

describe("DiffBody", () => {
  const [file] = parsePatch(PATCH);

  it("renders unified lines with gutters, hunk actions and saved comments", () => {
    const html = renderToStaticMarkup(
      <DiffBody
        file={file!}
        mode="unified"
        review={review}
        hunkActions={(hunk) => <i data-h={hunk} />}
      />,
    );
    expect(html).toContain("@@ -1,3 +1,3 @@ fn");
    expect(html).toContain('data-kind="del"');
    expect(html).toContain('data-kind="add"');
    expect(html).toContain('data-h="0"');
    expect(html).toContain("why this?");
    expect(html).toContain("data-review-comment");
  });

  it("renders the split view with the old and the new side next to each other", () => {
    const html = renderToStaticMarkup(<DiffBody file={file!} mode="split" />);
    expect(html.match(/data-side="left"/g)).toHaveLength(3);
    expect(html.match(/data-side="right"/g)).toHaveLength(3);
    expect(html).not.toContain("data-review-comment");
  });

  it("explains an empty diff", () => {
    const [renamed] = parsePatch(
      "diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y\n",
    );
    expect(renamed).toMatchObject({ status: "renamed", oldPath: "x", path: "y" });
    expect(renderToStaticMarkup(<DiffBody file={renamed!} mode="unified" />)).toContain("<div");
  });
});

describe("DiffBody once highlight.js is loaded", () => {
  it("renders highlighted lines instead of crashing on the stored highlighter function", async () => {
    await preloadHighlighter();
    const [ts] = parsePatch(`diff --git a/x.ts b/x.ts
--- a/x.ts
+++ b/x.ts
@@ -1 +1 @@
-const a = 1;
+const b = "two";
`);
    const html = renderToStaticMarkup(<DiffBody file={ts!} mode="unified" />);
    expect(html).toContain("hljs-keyword");
    expect(html).toContain("hljs-string");
  });
});

describe("DiffBody word-level marks", () => {
  it("marks the changed words of a paired removed and added line, in both views", () => {
    const [file] = parsePatch(`diff --git a/n.txt b/n.txt
--- a/n.txt
+++ b/n.txt
@@ -1 +1 @@
-the quick brown fox
+the quick red fox
`);
    for (const mode of ["unified", "split"] as const) {
      const html = renderToStaticMarkup(<DiffBody file={file!} mode={mode} />);
      expect(html).toContain("<mark>brown</mark>");
      expect(html).toContain("<mark>red</mark>");
    }
  });
});

describe("DiffBody on a huge file", () => {
  it("draws the first lines and offers the rest on request", () => {
    const body = Array.from({ length: 5000 }, (_, i) => `+line ${i}`).join("\n");
    const [file] = parsePatch(
      `diff --git a/big.txt b/big.txt\nnew file mode 100644\n--- /dev/null\n+++ b/big.txt\n@@ -0,0 +1,5000 @@\n${body}\n`,
    );
    const html = renderToStaticMarkup(<DiffBody file={file!} mode="unified" />);
    expect(html.match(/data-kind="add"/g)!.length).toBeLessThan(2100);
    expect(html).toContain("data-diff-rest");
    expect(
      renderToStaticMarkup(<DiffBody file={parsePatch(PATCH_SMALL)[0]!} mode="unified" />),
    ).not.toContain("data-diff-rest");
  });
});

const PATCH_SMALL = `diff --git a/a b/a
--- a/a
+++ b/a
@@ -1 +1 @@
-x
+y
`;
