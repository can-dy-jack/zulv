import { describe, expect, it } from "vite-plus/test";
import { conflictPrompt } from "./conflicts.ts";

describe("conflictPrompt", () => {
  it("names the operation, lists the files and forbids continuing by itself", () => {
    const text = conflictPrompt("rebase", ["a.ts", "src/b.ts"]);
    expect(text).toContain("A rebase is in progress");
    expect(text).toContain("- a.ts\n- src/b.ts");
    expect(text).toContain("`git rebase --continue`");
    expect(text).toContain("do not abort");
  });

  it("caps a very long list", () => {
    const files = Array.from({ length: 60 }, (_, i) => `f${i}.ts`);
    expect(conflictPrompt("merge", files)).toContain("… and 10 more");
  });
});
