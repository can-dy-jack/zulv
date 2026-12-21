import { describe, expect, it } from "vite-plus/test";
import {
  MAX_TEXT_CHARS,
  normalizeToolDetail,
  toolDetailSummary,
  unifiedDiff,
} from "./toolDetail.ts";

describe("unifiedDiff", () => {
  it("只留改动附近 3 行上下文,行号从改动处算", () => {
    const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
    const after = before.replace("line 10", "line ten");
    const diff = unifiedDiff(before, after);
    expect(diff).toMatchObject({ additions: 1, deletions: 1, truncated: false });
    expect(diff.patch).toBe(
      [
        "@@ -7,7 +7,7 @@",
        " line 7",
        " line 8",
        " line 9",
        "-line 10",
        "+line ten",
        " line 11",
        " line 12",
        " line 13",
      ].join("\n"),
    );
  });

  it("相隔很远的改动分成两个 hunk", () => {
    const before = Array.from({ length: 30 }, (_, index) => `l${index}`);
    const after = [...before];
    after[2] = "changed";
    after[25] = "changed too";
    const diff = unifiedDiff(before.join("\n"), after.join("\n"));
    expect(diff.patch.match(/^@@/gm)).toHaveLength(2);
  });

  it("新文件:全是新增", () => {
    const diff = unifiedDiff(null, "a\nb\n");
    expect(diff).toMatchObject({ additions: 2, deletions: 0 });
    expect(diff.patch).toBe("@@ -0,0 +1,2 @@\n+a\n+b");
  });

  it("插入和删除行", () => {
    const diff = unifiedDiff("a\nb\nc", "a\nx\nc\nd");
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);
    expect(diff.patch).toBe("@@ -1,3 +1,4 @@\n a\n-b\n+x\n c\n+d");
  });

  it("内容太大时不算 diff,只给行数", () => {
    const big = "x\n".repeat(250_000);
    const diff = unifiedDiff(big, `${big}y\n`);
    expect(diff).toMatchObject({ patch: "", truncated: true, additions: 250_001 });
  });
});

describe("normalizeToolDetail", () => {
  it("没有输入也没有输出时是 null", () => {
    expect(normalizeToolDetail(undefined)).toBeNull();
    expect(normalizeToolDetail({ input: " ", outputs: [{ type: "text", text: "\n" }] })).toBeNull();
  });

  it("去掉包住整段输出的代码围栏和末尾空白", () => {
    expect(
      normalizeToolDetail({
        input: "ls",
        outputs: [{ type: "text", text: "```console\na.txt\nb.txt\n```\n" }],
      }),
    ).toEqual({ input: "ls", blocks: [{ type: "text", text: "a.txt\nb.txt" }] });
  });

  it("很长的输出留开头和结尾", () => {
    const text = `${"a".repeat(MAX_TEXT_CHARS)}END`;
    const detail = normalizeToolDetail({ outputs: [{ type: "text", text }] });
    const block = detail?.blocks[0];
    expect(block?.type === "text" && block.truncated).toBe(true);
    expect(block?.type === "text" && block.text.endsWith("END")).toBe(true);
    expect(block?.type === "text" && block.text.length).toBeLessThan(MAX_TEXT_CHARS + 10);
  });

  it("diff 块带行数,摘要按所有 diff 加总", () => {
    const detail = normalizeToolDetail({
      outputs: [
        { type: "diff", path: "a.ts", oldText: "1\n2", newText: "1\n3" },
        { type: "diff", path: "b.ts", oldText: null, newText: "x\ny" },
      ],
    })!;
    expect(detail.blocks.map((block) => block.type === "diff" && block.path)).toEqual([
      "a.ts",
      "b.ts",
    ]);
    expect(toolDetailSummary(detail)).toEqual({ additions: 3, deletions: 1 });
    expect(toolDetailSummary({ blocks: [{ type: "text", text: "x" }] })).toEqual({});
  });

  it("agent 给的 patch 去掉文件头、保留真实行号", () => {
    const detail = normalizeToolDetail({
      outputs: [
        {
          type: "patch",
          path: "a.ts",
          patch: "--- a.ts\n+++ a.ts\n@@ -40,3 +40,3 @@\n keep\n-old\n+new\n keep\n",
        },
      ],
    })!;
    expect(detail.blocks).toEqual([
      {
        type: "diff",
        path: "a.ts",
        patch: "@@ -40,3 +40,3 @@\n keep\n-old\n+new\n keep",
        additions: 1,
        deletions: 1,
      },
    ]);
  });
});
