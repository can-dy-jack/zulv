import { describe, expect, it } from "vite-plus/test";
import { pickEvictions } from "./browserStore.ts";

describe("pickEvictions", () => {
  it("evicts nothing within the limit", () => {
    expect(pickEvictions([{ key: "a", keep: false, lastShownAt: 1 }], 2)).toEqual([]);
  });

  it("evicts the least recently shown first and never the kept ones", () => {
    const candidates = [
      { key: "visible", keep: true, lastShownAt: 0 },
      { key: "old", keep: false, lastShownAt: 1 },
      { key: "newer", keep: false, lastShownAt: 5 },
      { key: "oldest", keep: false, lastShownAt: -1 },
    ];
    expect(pickEvictions(candidates, 2)).toEqual(["oldest", "old"]);
  });

  it("stays over the limit rather than evicting kept instances", () => {
    const candidates = [
      { key: "a", keep: true, lastShownAt: 0 },
      { key: "b", keep: true, lastShownAt: 1 },
    ];
    expect(pickEvictions(candidates, 1)).toEqual([]);
  });
});
