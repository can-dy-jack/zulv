import { describe, expect, it } from "vite-plus/test";
import { ompProfile } from "./omp.ts";

describe("omp bridge format", () => {
  it("treats URL reads as fetches and maps web_search and multi-path edits", () => {
    expect(ompProfile("read", { path: "https://a.example/x" }, "/w")).toEqual({
      name: "web.fetch",
      input: { url: "https://a.example/x" },
    });
    expect(ompProfile("read", { path: "a.md" }, "/w")).toEqual({
      name: "file.read",
      input: { path: "/w/a.md" },
    });
    expect(ompProfile("web_search", { query: "q" }, "/w")).toEqual({
      name: "web.search",
      input: { queries: ["q"] },
    });
    expect(ompProfile("edit", { input: "patch", paths: ["a.ts", "/w/b.ts"] }, "/w")).toEqual({
      name: "file.modify",
      input: {
        operations: [
          { kind: "edit", path: "/w/a.ts" },
          { kind: "edit", path: "/w/b.ts" },
        ],
      },
    });
    expect(ompProfile("bash", { command: "ls" }, "/w")).toEqual({
      name: "shell",
      input: { command: "ls" },
    });
    expect(ompProfile("mcp__acme_search", {}, "/w")).toBeUndefined();
  });
});
