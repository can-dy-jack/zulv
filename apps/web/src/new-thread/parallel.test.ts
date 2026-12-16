import { describe, expect, it } from "vite-plus/test";
import { parallelTitle } from "./parallel.ts";

describe("parallelTitle", () => {
  it("uses the first non-empty line and numbers the attempt", () => {
    expect(parallelTitle("\n  Fix   the login bug \nmore", 2, 3)).toBe("Fix the login bug · 2/3");
  });

  it("clips a long first line without cutting characters in half", () => {
    const title = parallelTitle("修复登录页面".repeat(10), 1, 2);
    expect(title.endsWith("… · 1/2")).toBe(true);
    expect(Array.from(new Intl.Segmenter().segment(title.split("…")[0]!))).toHaveLength(40);
  });
});
