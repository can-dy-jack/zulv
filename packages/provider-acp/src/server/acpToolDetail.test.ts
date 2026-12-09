import { describe, expect, it } from "vite-plus/test";
import { acpToolDetail, acpToolInput, acpToolOutputs } from "./acpToolDetail.ts";

describe("acpToolInput", () => {
  it("命令:字符串原样,shell -c 的 argv 只取脚本,其他 argv 用空格拼", () => {
    expect(acpToolInput({ command: "ls -la" })).toBe("ls -la");
    expect(acpToolInput({ command: ["/bin/bash", "-lc", "vp test"] })).toBe("vp test");
    expect(acpToolInput({ command: ["git", "status"] })).toBe("git status");
  });

  it("没有命令时是参数的 JSON;空的没有输入", () => {
    expect(acpToolInput({ file_path: "/a.ts" })).toBe('{\n  "file_path": "/a.ts"\n}');
    expect(acpToolInput({})).toBeUndefined();
    expect(acpToolInput(undefined)).toBeUndefined();
  });
});

describe("acpToolOutputs", () => {
  it("取 content 里的文字块和 diff", () => {
    expect(
      acpToolOutputs(
        [
          { type: "content", content: { type: "text", text: "hello" } },
          { type: "diff", path: "/a.ts", oldText: "a", newText: "b" },
          { type: "diff", path: "/new.ts", newText: "x" },
          { type: "terminal", terminalId: "t1" },
          { type: "content", content: { type: "image", data: "..." } },
        ],
        { stdout: "ignored" },
      ),
    ).toEqual([
      { type: "text", text: "hello" },
      { type: "diff", path: "/a.ts", oldText: "a", newText: "b" },
      { type: "diff", path: "/new.ts", oldText: null, newText: "x" },
    ]);
  });

  it("content 里没东西时退回 rawOutput:常见字段加 stderr,否则整个 JSON", () => {
    expect(acpToolOutputs(undefined, "plain")).toEqual([{ type: "text", text: "plain" }]);
    expect(acpToolOutputs([], { stdout: "out", stderr: "err", exit_code: 1 })).toEqual([
      { type: "text", text: "out\nerr" },
    ]);
    expect(acpToolOutputs([], { formatted_output: "done" })).toEqual([
      { type: "text", text: "done" },
    ]);
    expect(acpToolOutputs([], { matches: 3 })).toEqual([
      { type: "text", text: '{\n  "matches": 3\n}' },
    ]);
    expect(
      acpToolOutputs(
        [],
        [
          { type: "text", text: "a" },
          { type: "text", text: "b" },
        ],
      ),
    ).toEqual([{ type: "text", text: "a\nb" }]);
    expect(acpToolOutputs([], {})).toEqual([]);
  });
});

describe("acpToolDetail", () => {
  it("没有输入也没有输出时是 undefined", () => {
    expect(acpToolDetail({})).toBeUndefined();
    expect(acpToolDetail({ rawInput: { command: "ls" } })).toEqual({ input: "ls", outputs: [] });
  });

  it("有 diff 时不重复参数 JSON", () => {
    const diff = { type: "diff", path: "/a.ts", oldText: "a", newText: "b" };
    expect(
      acpToolDetail({ rawInput: { file_path: "/a.ts", old_string: "a" }, content: [diff] }),
    ).toEqual({ outputs: [{ type: "diff", path: "/a.ts", oldText: "a", newText: "b" }] });
  });
});
