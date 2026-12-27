/** 词云排版:从中心沿螺线往外给每个词找第一个不重叠的位置。纯函数,量字宽的方法由调用方给。 */

export interface CloudWord {
  readonly word: string;
  readonly count: number;
}

export interface PlacedWord extends CloudWord {
  /** 词的中心点。 */
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly size: number;
}

const MIN_SIZE = 12;
/** 最大字号最多缩到这么小。 */
const MIN_MAX_SIZE = 24;
/** 词与词之间至少留的空。 */
const GAP = 4;
/** 螺线上相邻两个候选点、相邻两圈之间大约隔多远。 */
const STEP = 6;

type Measure = (text: string, size: number) => number;

/** `words` 按次数从多到少。放不下九成就把最大字号调小重排,实在放不下的词不出现。 */
export function layoutWordCloud(
  words: ReadonlyArray<CloudWord>,
  width: number,
  height: number,
  measure: Measure,
): PlacedWord[] {
  if (words.length === 0 || width <= 0 || height <= 0) return [];
  let maxSize = Math.max(MIN_MAX_SIZE, Math.min(64, width / 9, height / 5));
  for (;;) {
    const placed = place(words, width, height, measure, maxSize);
    if (placed.length >= words.length * 0.9 || maxSize <= MIN_MAX_SIZE) return placed;
    maxSize = Math.max(MIN_MAX_SIZE, maxSize * 0.8);
  }
}

function place(
  words: ReadonlyArray<CloudWord>,
  width: number,
  height: number,
  measure: Measure,
  maxSize: number,
): PlacedWord[] {
  const most = words[0]!.count;
  const least = words.at(-1)!.count;
  // 螺线按画布的宽高比拉扁
  const stretch = width / height;
  const reach = Math.hypot(width, height) / 2;
  const placed: PlacedWord[] = [];
  for (const { word, count } of words) {
    const weight = most === least ? 0.5 : Math.sqrt((count - least) / (most - least));
    const size = Math.round(MIN_SIZE + (maxSize - MIN_SIZE) * weight);
    const box = { width: measure(word, size), height: size * 1.15 };
    if (box.width > width || box.height > height) continue;
    for (let angle = 0, radius = 0; radius <= reach; angle += STEP / (radius + STEP)) {
      radius = (STEP * angle) / (2 * Math.PI);
      const x = width / 2 + radius * Math.cos(angle) * stretch;
      const y = height / 2 + radius * Math.sin(angle);
      const inside =
        x - box.width / 2 >= 0 &&
        x + box.width / 2 <= width &&
        y - box.height / 2 >= 0 &&
        y + box.height / 2 <= height;
      const free =
        inside &&
        placed.every(
          (other) =>
            Math.abs(x - other.x) >= (box.width + other.width) / 2 + GAP ||
            Math.abs(y - other.y) >= (box.height + other.height) / 2 + GAP,
        );
      if (free) {
        placed.push({ word, count, x, y, size, ...box });
        break;
      }
    }
  }
  return placed;
}
