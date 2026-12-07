import { describe, expect, it } from "vite-plus/test";
import { parsePatch } from "./DiffPanel.tsx";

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
    expect(a).toMatchObject({ path: "src/a.ts", additions: 1, deletions: 1 });
    expect(a!.lines.map((line) => [line.kind, line.oldNo, line.newNo])).toEqual([
      ["hunk", null, null],
      ["ctx", 1, 1],
      ["del", 2, null],
      ["add", null, 2],
      ["ctx", 3, 3],
    ]);
    expect(b).toMatchObject({ path: "b.txt", additions: 2, deletions: 0 });
    expect(b!.lines.map((line) => line.kind)).toEqual(["meta", "hunk", "add", "add"]);
  });

  it("returns nothing for an empty patch", () => {
    expect(parsePatch("")).toEqual([]);
  });
});
