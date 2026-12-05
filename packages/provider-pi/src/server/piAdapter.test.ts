import { describe, expect, it } from "vite-plus/test";
import { piToolKind, piToolTitle } from "./piAdapter.ts";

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
