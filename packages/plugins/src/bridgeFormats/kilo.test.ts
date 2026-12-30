import { describe, expect, it } from "vite-plus/test";
import { kiloProfile, kiloResult } from "./kilo.ts";

describe("kilo bridge format", () => {
  it("maps Kilo's tools and reads the bash exit code", () => {
    expect(kiloProfile("bash", { command: "ls" }, "/w")).toEqual({
      name: "shell",
      input: { command: "ls" },
    });
    expect(kiloProfile("read", { filePath: "a.ts" }, "/w")).toEqual({
      name: "file.read",
      input: { path: "/w/a.ts" },
    });
    expect(kiloProfile("apply_patch", { patchText: "*** Delete File: x.ts" }, "/w")?.input).toEqual(
      {
        operations: [{ kind: "delete", path: "/w/x.ts" }],
      },
    );
    expect(kiloProfile("websearch", { query: "q" }, "/w")?.name).toBe("web.search");
    expect(kiloProfile("kilo_memory_recall", {}, "/w")).toBeUndefined();
    const shell = kiloProfile("bash", { command: "ls" }, "/w");
    expect(kiloResult(shell, { output: "a", metadata: { exit: 0 } })).toEqual({
      output: "a",
      exit_code: 0,
    });
    expect(kiloResult(shell, { output: "a", metadata: { exit: null } })).toBeUndefined();
  });
});
