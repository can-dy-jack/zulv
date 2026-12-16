import { describe, expect, it } from "vite-plus/test";
import { descendants, parsePsTree } from "./processTree.ts";

describe("process tree", () => {
  it("collects all descendants of the roots", () => {
    const tree = parsePsTree(
      ["  1     0", " 10     1", " 11    10", " 12    11", " 20     1", ""].join("\n"),
    );
    expect([...descendants(tree, [10])].sort((a, b) => a - b)).toEqual([10, 11, 12]);
    expect([...descendants(tree, [20, 99])].sort((a, b) => a - b)).toEqual([20, 99]);
  });
});
