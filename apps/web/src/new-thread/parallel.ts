const MAX_TOPIC_CHARS = 40;
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** 并行方案线程的标题:任务第一行的开头 + `· 方案 k/N`,几个线程在侧栏里挨在一起能认出是一组。 */
export function parallelTitle(text: string, index: number, count: number): string {
  const line =
    text
      .split(/\r?\n/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .find((part) => part !== "") ?? "";
  const graphemes = Array.from(segmenter.segment(line), (part) => part.segment);
  const topic =
    graphemes.length > MAX_TOPIC_CHARS ? `${graphemes.slice(0, MAX_TOPIC_CHARS).join("")}…` : line;
  return `${topic} · ${index}/${count}`;
}

/** 去掉 `parallelTitle` 加的 ` · k/N` 后缀(采用某个方案时拿任务本身当提交说明)。 */
export function parallelTopic(title: string): string {
  return title.replace(/ · \d+\/\d+$/, "");
}
