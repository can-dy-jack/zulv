import { describe, expect, it } from "vite-plus/test";
import { columnsFor } from "./columns.ts";

describe("columnsFor", () => {
  it("puts 4 cards in a row when wide, 3 normally, 2 when narrow and 1 when very narrow", () => {
    expect(columnsFor(1246)).toBe(4);
    expect(columnsFor(1160)).toBe(4);
    expect(columnsFor(1159)).toBe(3);
    expect(columnsFor(860)).toBe(3);
    expect(columnsFor(859)).toBe(2);
    expect(columnsFor(570)).toBe(2);
    expect(columnsFor(569)).toBe(1);
    expect(columnsFor(0)).toBe(1);
  });
});
