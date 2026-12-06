import { describe, expect, it } from "vite-plus/test";
import { piModelCatalog, piToolKind, piToolTitle, splitPiModelId } from "./piAdapter.ts";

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
        { id: "p/a", name: "A", description: "p" },
        { id: "q/b", name: "b", description: "q" },
      ],
      currentId: "q/b",
    });
  });
});
