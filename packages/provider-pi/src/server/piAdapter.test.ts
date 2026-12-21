import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  piModelCatalog,
  piThinkingLevels,
  piResultImages,
  piToolDetail,
  piToolKind,
  piToolTitle,
  splitPiModelId,
  piCacheUsage,
  piMessageUsage,
  piSlashCommands,
  piDialog,
  piPartialArgs,
  readBeforeWrite,
} from "./piAdapter.ts";

describe("piMessageUsage", () => {
  const message = {
    role: "assistant",
    provider: "deepseek",
    model: "deepseek-flash",
    usage: { input: 10325, output: 152, cacheRead: 7, cacheWrite: 3, reasoning: 104 },
  };

  it("reads one request's usage with the provider/id model name", () => {
    expect(piMessageUsage(message)).toEqual({
      model: "deepseek/deepseek-flash",
      tokens: { input: 10325, cacheRead: 7, cacheWrite: 3, output: 152, reasoning: 104 },
    });
  });

  it("treats missing cache and reasoning as 0, keeps reasoning within output, and the model as unknown", () => {
    expect(piMessageUsage({ usage: { input: 1, output: 2, reasoning: 9 } })).toEqual({
      model: null,
      tokens: { input: 1, cacheRead: 0, cacheWrite: 0, output: 2, reasoning: 2 },
    });
  });

  it("bills the model the provider actually used, and takes only provider-reported cost", () => {
    expect(
      piMessageUsage({
        provider: "openrouter",
        model: "openrouter/free",
        responseModel: "nvidia/nemotron:free",
        usage: { input: 1, output: 2, cost: { total: 0, totalFromProvider: true } },
      }),
    ).toMatchObject({ model: "openrouter/nvidia/nemotron:free", costUsd: 0 });
    // pi 按价目表估的金额不要
    expect(
      piMessageUsage({
        ...message,
        usage: { ...message.usage, cost: { total: 9, totalFromProvider: false } },
      }),
    ).not.toHaveProperty("costUsd");
  });

  it("is undefined when input or output is missing or not a plain count", () => {
    expect(piMessageUsage(undefined)).toBeUndefined();
    expect(piMessageUsage({ usage: { output: 1 } })).toBeUndefined();
    expect(piMessageUsage({ usage: { input: 1 } })).toBeUndefined();
    expect(piMessageUsage({ usage: { input: -1, output: 1 } })).toBeUndefined();
    expect(piMessageUsage({ usage: { input: "1", output: 1 } })).toBeUndefined();
  });
});

describe("piToolTitle", () => {
  it("shows the first line of a bash command", () => {
    expect(piToolTitle("bash", { command: "npm test\necho done" })).toBe("bash: npm test");
  });

  it("shows the path for file tools, and just the name otherwise", () => {
    expect(piToolTitle("write", { path: "/a/b.txt", content: "x" })).toBe("write /a/b.txt");
    expect(piToolTitle("read", { file_path: "/a/c.ts" })).toBe("read /a/c.ts");
    expect(piToolTitle("custom", { foo: 1 })).toBe("custom");
    expect(piToolTitle("custom", undefined)).toBe("custom");
  });

  it("clips very long titles", () => {
    expect(piToolTitle("bash", { command: "x".repeat(500) }).length).toBeLessThan(130);
  });
});

describe("piResultImages", () => {
  it("picks the image blocks out of a tool result", () => {
    expect(
      piResultImages({
        content: [
          { type: "text", text: "Read image file [image/png]" },
          { type: "image", data: "QUJD", mimeType: "image/png" },
          { type: "image", data: "REVG" },
        ],
      }),
    ).toEqual([{ mimeType: "image/png", data: "QUJD" }]);
  });

  it("is empty without content", () => {
    expect([piResultImages(undefined), piResultImages({ content: "x" })]).toEqual([[], []]);
  });
});

describe("piToolKind", () => {
  it("maps pi tools onto the generic tool kinds", () => {
    expect([
      piToolKind("read"),
      piToolKind("edit"),
      piToolKind("write"),
      piToolKind("bash"),
    ]).toEqual(["read", "edit", "edit", "execute"]);
    expect(piToolKind("anything")).toBe("other");
  });
});

describe("pi models", () => {
  it("splits provider/id on the first slash only", () => {
    expect(splitPiModelId("openrouter/~anthropic/claude-latest")).toEqual({
      provider: "openrouter",
      modelId: "~anthropic/claude-latest",
    });
    expect(splitPiModelId("nope")).toBeNull();
    expect(splitPiModelId("/x")).toBeNull();
  });

  it("builds the catalog from get_available_models and get_state", () => {
    const catalog = piModelCatalog(
      {
        models: [
          { id: "a", name: "A", provider: "p" },
          { id: "a", name: "dup", provider: "p" },
          { id: "b", provider: "q" },
          { name: "no id" },
        ],
      },
      { model: { id: "b", provider: "q" } },
    );
    expect(catalog).toEqual({
      models: [
        { id: "p/a", name: "A" },
        { id: "q/b", name: "b" },
      ],
      currentId: "q/b",
    });
  });

  it("reads context, output, modalities and thinking levels from the model object", () => {
    const catalog = piModelCatalog(
      {
        models: [
          {
            id: "flash",
            provider: "deepseek",
            name: "Flash",
            reasoning: true,
            input: ["text", "image", "bogus"],
            contextWindow: 1_000_000,
            maxTokens: 384_000,
            thinkingLevelMap: { minimal: null, low: "low", medium: null, high: "high", max: "max" },
          },
          { id: "plain", provider: "x", name: "Plain", reasoning: false, contextWindow: 0 },
        ],
      },
      null,
    );
    expect(catalog.models[0]?.capabilities).toEqual({
      contextWindow: 1_000_000,
      maxOutput: 384_000,
      input: ["text", "image"],
      reasoning: true,
      thinkingLevels: [{ id: "off" }, { id: "low" }, { id: "high" }, { id: "max" }],
    });
    expect(catalog.models[1]?.capabilities).toEqual({
      reasoning: false,
      thinkingLevels: [{ id: "off" }],
    });
  });

  it("reads positive USD pricing from cost and ignores zero-cost local entries", () => {
    const catalog = piModelCatalog(
      {
        models: [
          {
            id: "deepseek-flash",
            provider: "deepseek",
            name: "DeepSeek Flash",
            cost: { input: 0.3, output: 1.2, cacheRead: 0.006, cacheWrite: 0 },
          },
          {
            id: "claude-opus",
            provider: "anthropic",
            name: "Claude Opus",
            cost: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
          },
          {
            id: "local-llama",
            provider: "ollama",
            name: "Local Llama",
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          },
        ],
      },
      null,
    );
    expect(catalog.models[0]?.pricing).toEqual({
      tier: "low",
      input: 0.3,
      cacheRead: 0.006,
      output: 1.2,
    });
    expect(catalog.models[1]?.pricing).toEqual({
      tier: "high",
      input: 5,
      cacheRead: 0.5,
      cacheWrite: 6.25,
      output: 25,
    });
    expect(catalog.models[2]?.pricing).toBeUndefined();
  });

  it("only offers xhigh and max when the map allows them, and drops null levels", () => {
    const ids = (model: unknown) => piThinkingLevels(model).map((level) => level.id);
    expect(ids({ reasoning: true })).toEqual(["off", "minimal", "low", "medium", "high"]);
    expect(ids({ reasoning: true, thinkingLevelMap: { off: null, xhigh: "xhigh" } })).toEqual([
      "minimal",
      "low",
      "medium",
      "high",
      "xhigh",
    ]);
    expect(ids({ reasoning: false })).toEqual(["off"]);
  });
});

describe("piToolDetail", () => {
  const output = (text: string) => ({ content: [{ type: "text", text }] });

  it("bash:命令加输出", () => {
    expect(piToolDetail("bash", { command: "ls" }, output("a.txt"))).toEqual({
      input: "ls",
      outputs: [{ type: "text", text: "a.txt" }],
    });
  });

  it("edit / write:按参数算 diff,不再重复给参数 JSON", () => {
    expect(
      piToolDetail("edit", { path: "/a.ts", oldText: "x", newText: "y" }, output("ok")),
    ).toEqual({
      outputs: [
        { type: "diff", path: "/a.ts", oldText: "x", newText: "y" },
        { type: "text", text: "ok" },
      ],
    });
    expect(
      piToolDetail("edit", { path: "/a.ts", edits: [{ oldText: "1", newText: "2" }] }, undefined)
        ?.outputs,
    ).toEqual([{ type: "diff", path: "/a.ts", oldText: "1", newText: "2" }]);
    expect(piToolDetail("write", { path: "/b.ts", content: "hi" }, undefined)?.outputs).toEqual([
      { type: "diff", path: "/b.ts", oldText: null, newText: "hi" },
    ]);
  });

  it("edit 有 pi 算好的 patch 就用它;write 读到了原来的内容就是改动,和写进去的一样分不清就还当新文件", () => {
    const patch = "--- a.ts\n+++ a.ts\n@@ -9,1 +9,1 @@\n-x\n+y\n";
    expect(
      piToolDetail(
        "edit",
        { path: "/a.ts", oldText: "x", newText: "y" },
        { content: [{ type: "text", text: "ok" }], details: { patch, firstChangedLine: 9 } },
      )?.outputs,
    ).toEqual([
      { type: "patch", path: "/a.ts", patch },
      { type: "text", text: "ok" },
    ]);
    const write = (before: string | null | undefined) =>
      piToolDetail("write", { path: "/b.ts", content: "new" }, undefined, before)?.outputs[0];
    expect(write("old")).toEqual({ type: "diff", path: "/b.ts", oldText: "old", newText: "new" });
    expect(write("new")).toMatchObject({ oldText: null });
    expect(write(null)).toMatchObject({ oldText: null });
    expect(write(undefined)).toMatchObject({ oldText: null });
  });

  it("读到的图片当前模型不收:输出里补一句", () => {
    expect(
      piToolDetail(
        "read",
        { path: "/a.png" },
        { content: [], details: { imageUnsupportedByModel: "fast" } },
      )?.outputs,
    ).toEqual([
      { type: "text", text: "The image was not sent to the model: fast does not accept images." },
    ]);
  });

  it("其他工具给参数 JSON;什么都没有时是 undefined", () => {
    expect(piToolDetail("read", { path: "/a.ts" }, undefined)).toEqual({
      input: '{\n  "path": "/a.ts"\n}',
      outputs: [],
    });
    expect(piToolDetail("ls", {}, undefined)).toBeUndefined();
  });
});

describe("piCacheUsage", () => {
  it("reads the token breakdown from get_session_stats", () => {
    expect(
      piCacheUsage({ input: 50_000, output: 10_000, cacheRead: 40_000, cacheWrite: 5_000 }),
    ).toEqual({
      input: 50_000,
      read: 40_000,
      write: 5_000,
    });
    expect(piCacheUsage({ input: 1, cacheRead: 2 })).toEqual({ input: 1, read: 2 });
  });
  it("is undefined when input or cacheRead is missing", () => {
    expect(piCacheUsage(undefined)).toBeUndefined();
    expect(piCacheUsage({ input: 1 })).toBeUndefined();
    expect(piCacheUsage({ cacheRead: 1 })).toBeUndefined();
    expect(piCacheUsage({ input: "1", cacheRead: 1 })).toBeUndefined();
  });
});

describe("piSlashCommands", () => {
  it("模板、技能、扩展命令都收参数;没有说明的不带 description", () => {
    expect(
      piSlashCommands({
        commands: [
          {
            name: "fix-tests",
            description: " Fix failing tests ",
            source: "prompt",
            sourceInfo: { scope: "project" },
          },
          { name: "skill:review", description: "", source: "skill", sourceInfo: { scope: "user" } },
          { name: "/ext", source: "extension", sourceInfo: { scope: "temporary" } },
          { name: "odd", source: "mystery" },
          { name: "", source: "prompt" },
          { description: "no name" },
        ],
      }),
    ).toEqual([
      {
        name: "fix-tests",
        description: "Fix failing tests",
        input: {},
        source: "prompt",
        scope: "project",
      },
      { name: "skill:review", input: {}, source: "skill", scope: "user" },
      { name: "ext", input: {}, source: "extension" },
      { name: "odd", input: {} },
    ]);
  });

  it("响应不对时是空列表", () => {
    expect(piSlashCommands(null)).toEqual([]);
    expect(piSlashCommands({ commands: "x" })).toEqual([]);
  });
});

describe("piDialog", () => {
  const ui = (fields: Record<string, unknown>) => ({
    type: "extension_ui_request",
    id: "u1",
    ...fields,
  });

  it("select:一道必答单选,值用序号(选项可以重名),交回选中的原文", () => {
    const dialog = piDialog(
      ui({
        method: "select",
        title: "Allow dangerous command?",
        options: ["Allow", "Block", "Allow"],
      }),
    )!;
    expect(dialog.title).toBe("Allow dangerous command?");
    expect(dialog.questions).toEqual([
      {
        key: "answer",
        kind: "single",
        options: [
          { value: "0", label: "Allow" },
          { value: "1", label: "Block" },
          { value: "2", label: "Allow" },
        ],
        allowOther: false,
        required: true,
      },
    ]);
    expect(dialog.response("submit", [{ key: "answer", values: ["1"] }])).toEqual({
      value: "Block",
    });
    expect(dialog.response("submit", [{ key: "answer", values: ["9"] }])).toEqual({
      cancelled: true,
    });
    expect(dialog.response("skip", undefined)).toEqual({ cancelled: true });
  });

  it("confirm:正文放进问题,是 / 否翻成 confirmed,跳过是取消", () => {
    const dialog = piDialog(
      ui({
        method: "confirm",
        title: "Clear session?",
        message: "All messages will be lost.",
        timeout: 5000,
      }),
    )!;
    expect(dialog.timeoutMs).toBe(5000);
    expect(dialog.questions[0]).toMatchObject({
      prompt: "All messages will be lost.",
      kind: "single",
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ],
    });
    expect(dialog.response("submit", [{ key: "answer", values: ["yes"] }])).toEqual({
      confirmed: true,
    });
    expect(dialog.response("submit", [{ key: "answer", values: ["no"] }])).toEqual({
      confirmed: false,
    });
    expect(dialog.response("skip", undefined)).toEqual({ cancelled: true });
  });

  it("input / editor:文本题,editor 是多行并带预填;没填就交回空串", () => {
    const input = piDialog(ui({ method: "input", title: "Branch", placeholder: "feature/x" }))!;
    expect(input.questions).toEqual([
      { key: "answer", prompt: "feature/x", kind: "text", options: [], allowOther: true },
    ]);
    expect(input.response("submit", [{ key: "answer", values: [], other: "main" }])).toEqual({
      value: "main",
    });
    expect(input.response("submit", [])).toEqual({ value: "" });

    const editor = piDialog(ui({ method: "editor", title: "Edit", prefill: "a\nb" }))!;
    expect(editor.questions[0]).toMatchObject({
      kind: "text",
      multiline: true,
      initialText: "a\nb",
    });
    expect(editor.response("skip", undefined)).toEqual({ cancelled: true });
  });

  it("不用回答的扩展 UI 不是弹窗;没有标题时给个兜底", () => {
    expect(piDialog(ui({ method: "notify", message: "hi" }))).toBeUndefined();
    expect(piDialog(ui({ method: "input" }))!.title).toBe("Question");
  });
});

describe("piPartialArgs", () => {
  it("从半截参数里取已经写出来的路径和命令(没写完的也取)", () => {
    expect(piPartialArgs('{"path":"/src/a')).toEqual({ path: "/src/a" });
    expect(piPartialArgs('{"path":"/a b.ts","content":"x')).toEqual({ path: "/a b.ts" });
    expect(piPartialArgs('{"command":"ls -la\\nwc')).toEqual({ command: "ls -la\nwc" });
    expect(piPartialArgs('{"command":"echo \\')).toEqual({ command: "echo " });
    expect(piPartialArgs('{"pa')).toEqual({});
  });
});

describe("readBeforeWrite", () => {
  it("读写之前的内容:相对路径按 cwd,原来没有是 null", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-before-"));
    writeFileSync(join(dir, "a.txt"), "old");
    expect(readBeforeWrite(dir, "a.txt")).toBe("old");
    expect(readBeforeWrite(dir, join(dir, "a.txt"))).toBe("old");
    expect(readBeforeWrite(dir, "missing.txt")).toBeNull();
    expect(readBeforeWrite(dir, ".")).toBeUndefined();
  });
});
