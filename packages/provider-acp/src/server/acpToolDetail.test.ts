import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  acpToolDetail,
  acpToolImages,
  acpToolInput,
  acpToolOutputs,
  acpToolTitle,
  cleanCommandText,
  mergeToolStream,
  readBeforeEdit,
  singleLocation,
} from "./acpToolDetail.ts";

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
      { type: "text", text: "Exit code: 1" },
    ]);
    // 只有退出码:不当成一段 JSON 输出,0 也不写
    expect(acpToolOutputs([], { exit_code: 0 })).toEqual([]);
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

describe("mergeToolStream", () => {
  it("命令输出逐块接上,退出码和 MCP 进度单独记,没有 _meta 原样返回", () => {
    let stream = mergeToolStream(undefined, {
      terminal_info: { cwd: "/w", terminal_id: "t" },
      terminal_output_delta: { data: "line-1\n", terminal_id: "t" },
    });
    stream = mergeToolStream(stream, { terminal_output_delta: { data: "line-2\n" } });
    stream = mergeToolStream(stream, undefined);
    stream = mergeToolStream(stream, { terminal_exit: { exit_code: 3, signal: null } });
    expect(stream).toEqual({ output: "line-1\nline-2\n", exitCode: 3 });
    expect(mergeToolStream(undefined, { terminal_output: { data: "zed" } })).toEqual({
      output: "zed",
    });
    expect(
      mergeToolStream(mergeToolStream(undefined, { mcp_output_delta: { data: " 1/2 " } }), {
        mcp_output_delta: { data: "2/2" },
      }),
    ).toEqual({ progress: "1/2\n2/2" });
    expect(mergeToolStream(undefined, { is_mcp_tool_call: true })).toBeUndefined();
  });

  it("很长的输出只留开头和结尾", () => {
    const stream = mergeToolStream(
      mergeToolStream(undefined, { terminal_output_delta: { data: "a".repeat(200_000) } }),
      { terminal_output_delta: { data: "b".repeat(200_000) } },
    );
    expect(stream!.output!.length).toBeLessThan(260_000);
    expect(stream!.output!.startsWith("aaa")).toBe(true);
    expect(stream!.output!.endsWith("bbb")).toBe(true);
  });
});

describe("acpToolOutputs with streamed output", () => {
  it("Codex 的终端命令:输出放在 terminal 块的位置,非 0 退出码另起一行", () => {
    expect(
      acpToolOutputs([{ type: "terminal", terminalId: "t" }], undefined, {
        output: "line-1\nline-2\n",
        exitCode: 3,
      }),
    ).toEqual([
      { type: "text", text: "line-1\nline-2\n" },
      { type: "text", text: "Exit code: 3" },
    ]);
    expect(
      acpToolOutputs([{ type: "terminal", terminalId: "t" }], undefined, {
        output: "ok",
        exitCode: 0,
      }),
    ).toEqual([{ type: "text", text: "ok" }]);
  });

  it("Codex 的读/搜索命令:没有 terminal 块,rawOutput 只有退出码", () => {
    expect(
      acpToolOutputs(undefined, { exit_code: 1 }, { output: "hello\nls: no such file\n" }),
    ).toEqual([
      { type: "text", text: "hello\nls: no such file\n" },
      { type: "text", text: "Exit code: 1" },
    ]);
  });

  it("MCP 进度只在别的什么都没有时显示", () => {
    expect(acpToolOutputs(undefined, undefined, { progress: "50%" })).toEqual([
      { type: "text", text: "50%" },
    ]);
    expect(acpToolOutputs(undefined, "done", { progress: "50%" })).toEqual([
      { type: "text", text: "done" },
    ]);
  });

  it("content 里有图片时不退回 rawOutput(里面是 base64)", () => {
    const content = [
      { type: "content", content: { type: "image", data: "AAAA", mimeType: "image/png" } },
    ];
    expect(acpToolOutputs(content, { status: "completed", result: "AAAA" })).toEqual([]);
    expect(acpToolImages(content)).toEqual([{ mimeType: "image/png", data: "AAAA" }]);
    expect(
      acpToolImages([
        { type: "content", content: { type: "text", text: "Revised prompt: x" } },
        { type: "content", content: { type: "image", data: "", mimeType: "image/png" } },
      ]),
    ).toEqual([]);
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

describe("Antigravity 的工具展示", () => {
  // 形状取自 Antigravity 1.6.1 的实测
  it("run_command:输入是 CommandLine,输出去掉固定的开头、CRLF 换成 LF", () => {
    expect(acpToolInput({ CommandLine: "ls -la", WaitMsBeforeAsync: 5000, toolSummary: "x" })).toBe(
      "ls -la",
    );
    const text = "Command exited with code 0.\n\nCommand output:\ntotal 16\r\n-rw-r--r-- a\r\n";
    expect(cleanCommandText(text)).toBe("total 16\n-rw-r--r-- a\n");
    expect(cleanCommandText("Command exited with code 1.\n\nCommand output:\n")).toBeUndefined();
    expect(cleanCommandText("plain\r\n")).toBe("plain\r\n");
    expect(
      acpToolOutputs([{ type: "content", content: { type: "text", text } }], {
        output: text,
        exit_code: 0,
      }),
    ).toEqual([{ type: "text", text: "total 16\n-rw-r--r-- a\n" }]);
    const empty = "Command exited with code 2.\n\nCommand output:\n";
    expect(
      acpToolOutputs([{ type: "content", content: { type: "text", text: empty } }], {
        output: empty,
        exit_code: 2,
      }),
    ).toEqual([{ type: "text", text: "Exit code: 2" }]);
  });

  it("diff 没给 oldText 时用改之前读到的内容;和写进去的一样就还当新文件", () => {
    const diff = [{ type: "diff", path: "/w/a.txt", newText: "NEW\n" }];
    expect(acpToolOutputs(diff, {}, undefined, "old\n")).toEqual([
      { type: "diff", path: "/w/a.txt", oldText: "old\n", newText: "NEW\n" },
    ]);
    expect(acpToolOutputs(diff, {}, undefined, "NEW\n")[0]).toMatchObject({ oldText: null });
    expect(acpToolOutputs(diff, {}, undefined, null)[0]).toMatchObject({ oldText: null });
    const given = [{ type: "diff", path: "/w/a.txt", oldText: "x", newText: "y" }];
    expect(acpToolOutputs(given, {}, undefined, "old")[0]).toMatchObject({ oldText: "x" });
  });

  it("readBeforeEdit 读已有的普通文件,不存在或相对路径是 null", () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-acp-before-"));
    writeFileSync(join(dir, "a.txt"), "old");
    expect(readBeforeEdit(join(dir, "a.txt"))).toBe("old");
    expect(readBeforeEdit(join(dir, "missing.txt"))).toBeNull();
    expect(readBeforeEdit(dir)).toBeNull();
    expect(readBeforeEdit("a.txt")).toBeNull();
    expect(readBeforeEdit(undefined)).toBeNull();
  });

  it("标题里 ../ 开头的路径换成相对工作目录或 ~ 的路径,别的标题不动", () => {
    expect(singleLocation([{ path: "/w/a.txt" }], "/w")).toBe("/w/a.txt");
    expect(singleLocation([{ path: "b.txt" }], "/w")).toBe("/w/b.txt");
    expect(singleLocation([{ path: "/a" }, { path: "/b" }], "/w")).toBeUndefined();
    expect(singleLocation(undefined, "/w")).toBeUndefined();
    const home = "/Users/me";
    expect(
      acpToolTitle("File ../../../../tmp/w/src/a.txt", "/tmp/w/src/a.txt", "/tmp/w", home),
    ).toBe("File src/a.txt");
    expect(
      acpToolTitle(
        "File ../../../../Users/me/.gemini/antigravity-cli/brain/s/plan.md",
        "/Users/me/.gemini/antigravity-cli/brain/s/plan.md",
        "/tmp/w",
        home,
      ),
    ).toBe("File ~/.gemini/antigravity-cli/brain/s/plan.md");
    expect(acpToolTitle("File ../../etc/hosts", "/etc/hosts", "/tmp/w", home)).toBe(
      "File /etc/hosts",
    );
    expect(acpToolTitle("File upper.txt", "/tmp/w/upper.txt", "/tmp/w", home)).toBe(
      "File upper.txt",
    );
    expect(acpToolTitle("Read ../a.txt", undefined, "/tmp/w", home)).toBe("Read ../a.txt");
    expect(acpToolTitle("ls -la", "/tmp/w", "/tmp/w", home)).toBe("ls -la");
  });
});
