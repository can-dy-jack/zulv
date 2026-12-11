import { describe, expect, it } from "vite-plus/test";
import { sortByIds } from "./agentOrder.ts";

describe("sortByIds", () => {
  const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  it("puts the named ids first and keeps the rest in order", () => {
    expect(sortByIds(items, ["c", "a"]).map((item) => item.id)).toEqual(["c", "a", "b", "d"]);
  });
  it("ignores unknown ids", () => {
    expect(sortByIds(items, ["x", "d"]).map((item) => item.id)).toEqual(["d", "a", "b", "c"]);
  });
});
