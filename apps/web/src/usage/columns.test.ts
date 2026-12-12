import { describe, expect, it } from "vite-plus/test";
import { columnsFor } from "./columns.ts";

describe("columnsFor", () => {
  it("needs a very wide dialog for 4 cards, 3 normally, 2 when narrow and 1 when very narrow", () => {
    expect(columnsFor(1920)).toBe(4);
    expect(columnsFor(1500)).toBe(4);
    expect(columnsFor(1499)).toBe(3);
    expect(columnsFor(1100)).toBe(3);
    expect(columnsFor(1099)).toBe(2);
    expect(columnsFor(740)).toBe(2);
    expect(columnsFor(739)).toBe(1);
    expect(columnsFor(0)).toBe(1);
  });
});
