import { findOccurrences } from "../ui/textFind.ts";

/** 可以查找的文本块:用户气泡正文、助手回复;`data-find-item` 是条目 id。 */
export const FIND_TEXT_SELECTOR = "[data-find-text]";
// 不参与查找的:图标、按钮、装饰(aria-hidden,如代码块行号)、代码块标题栏、公式
const IGNORE_SELECTOR = 'svg, button, [aria-hidden="true"], [data-find-ignore], .katex';

// 块级元素前后断开:跨段落、跨列表项的文字不连成一个命中(照 Dispatch 的 THREAD_FIND_BLOCK_TAGS)
const BLOCK_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "BR",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TBODY",
  "TD",
  "TH",
  "THEAD",
  "TR",
  "UL",
]);

export interface FindRange {
  readonly itemId: string;
  /** 条目里的第几个命中:重新计数后据此认回"当前这一个"。 */
  readonly occurrence: number;
  readonly range: Range;
}

/** 按文档顺序收集容器里所有命中;最多 `max` 个。按渲染出来的文字匹配,Markdown 标记不影响。 */
export function collectFindRanges(container: HTMLElement, query: string, max: number): FindRange[] {
  const ranges: FindRange[] = [];
  if (query.length === 0) return ranges;
  const document = container.ownerDocument;
  for (const scope of container.querySelectorAll<HTMLElement>(FIND_TEXT_SELECTOR)) {
    if (ranges.length >= max) break;
    const itemId = scope.dataset.findItem;
    if (itemId === undefined) continue;
    let occurrence = 0;
    let text = "";
    let nodes: Array<{ node: Text; start: number; end: number }> = [];
    const flush = () => {
      let startIndex = 0;
      let endIndex = 0;
      for (const offset of findOccurrences(text, query)) {
        if (ranges.length >= max) break;
        while (startIndex < nodes.length && nodes[startIndex]!.end <= offset) startIndex++;
        if (endIndex < startIndex) endIndex = startIndex;
        while (endIndex < nodes.length && nodes[endIndex]!.end < offset + query.length) endIndex++;
        const start = nodes[startIndex];
        const end = nodes[endIndex];
        if (start === undefined || end === undefined) continue;
        const range = document.createRange();
        range.setStart(start.node, offset - start.start);
        range.setEnd(end.node, offset + query.length - end.start);
        ranges.push({ itemId, occurrence: occurrence++, range });
      }
      text = "";
      nodes = [];
    };
    const visit = (node: Node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const value = node.nodeValue ?? "";
        const start = text.length;
        text += value;
        nodes.push({ node: node as Text, start, end: text.length });
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const element = node as Element;
      if (element.matches(IGNORE_SELECTOR)) return flush();
      const block = BLOCK_TAGS.has(element.tagName);
      if (block) flush();
      for (const child of element.childNodes) visit(child);
      if (block) flush();
    };
    visit(scope);
    flush();
  }
  return ranges;
}
