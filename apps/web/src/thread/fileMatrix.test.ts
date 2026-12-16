import { describe, expect, it } from "vite-plus/test";
import { parsePatch } from "../panels/diffModel.ts";
import { fileMatrix } from "./fileMatrix.ts";

const patch = (...paths: string[]) =>
  parsePatch(
    paths
      .map(
        (path) =>
          `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-a\n+b\n`,
      )
      .join(""),
  );

describe("fileMatrix", () => {
  it("puts the files that most attempts touched first and keeps attempt order", () => {
    const rows = fileMatrix([
      patch("a.ts", "only1.ts"),
      patch("a.ts", "b.ts"),
      patch("b.ts", "a.ts", "only3.ts"),
    ]);
    expect(rows.map((row) => [row.path, row.touched])).toEqual([
      ["a.ts", 3],
      ["b.ts", 2],
      ["only1.ts", 1],
      ["only3.ts", 1],
    ]);
    expect(rows[1]!.perAttempt.map((file) => file !== null)).toEqual([false, true, true]);
  });

  it("is empty when nothing changed", () => {
    expect(fileMatrix([[], []])).toEqual([]);
  });
});
