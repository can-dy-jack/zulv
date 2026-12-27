import { describe, expect, it } from "vite-plus/test";
import { layoutWordCloud } from "./wordCloudLayout.ts";

const measure = (text: string, size: number) => text.length * size * 0.6;
const words = Array.from({ length: 100 }, (_, index) => ({
  word: `word${index}`,
  count: 100 - index,
}));

describe("layoutWordCloud", () => {
  it("places words inside the canvas without overlapping", () => {
    const placed = layoutWordCloud(words, 800, 500, measure);
    expect(placed.length).toBeGreaterThanOrEqual(90);
    for (const [index, word] of placed.entries()) {
      expect(word.x - word.width / 2).toBeGreaterThanOrEqual(0);
      expect(word.x + word.width / 2).toBeLessThanOrEqual(800);
      expect(word.y - word.height / 2).toBeGreaterThanOrEqual(0);
      expect(word.y + word.height / 2).toBeLessThanOrEqual(500);
      for (const other of placed.slice(index + 1)) {
        const apartX = Math.abs(word.x - other.x) >= (word.width + other.width) / 2;
        const apartY = Math.abs(word.y - other.y) >= (word.height + other.height) / 2;
        expect(apartX || apartY, `${word.word} overlaps ${other.word}`).toBe(true);
      }
    }
  });

  it("draws frequent words larger, starting at the center", () => {
    const placed = layoutWordCloud(words, 800, 500, measure);
    expect(placed[0]).toMatchObject({ word: "word0", x: 400, y: 250 });
    expect(placed[0]!.size).toBeGreaterThan(placed.at(-1)!.size);
  });

  it("returns nothing for an empty canvas or list", () => {
    expect(layoutWordCloud(words, 0, 500, measure)).toEqual([]);
    expect(layoutWordCloud([], 800, 500, measure)).toEqual([]);
  });
});
