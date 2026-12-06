// 列表里的围栏可以在任意缩进处开始,闭合行最多再深三个空格。
// 反引号围栏的 info 串里不能再有反引号,所以 "```npm test``` runs" 是行内代码。
const FENCE_PATTERN = /^( *)(`{3,}(?![^`\r\n]*`)|~{3,})/;
// CommonMark 的空行只含空格和 tab。
const BLANK_LINE_PATTERN = /^[ \t]*$/;
// 要求后面跟空白,这样流式输出时写了一半的列表标记不会误判。
const LIST_ITEM_START_PATTERN = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;
const SECTION_TITLE_PATTERN = /^ {0,3}(?:#{1,6}(?:[ \t]|$)|\*\*(?:[^*]|\*(?!\*))+\*\*:?$)/;
// 不缩进的 ATX 标题会直接结束前面的段落和列表,加粗行不会。
const TOP_LEVEL_HEADING_PATTERN = /^#{1,6}(?:[ \t]|$)/;
// 对没写完的那一行,等价于 LIST_ITEM_START_PATTERN(不用先切出这一行)。
const PARTIAL_LIST_ITEM_START_PATTERN = /[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t][ \t\r]*[^ \t\r]/y;

interface Scan {
  readonly text: string;
  /** 没写完的那一行的起点;它之前的行都扫过了。 */
  readonly lineStart: number;
  readonly openFence: { readonly marker: string; readonly indent: number } | null;
  readonly boundary: number;
  readonly titleAwaitingContent: boolean;
}

function trimLineEnd(text: string, start: number, end: number): string {
  while (end > start) {
    const char = text.charCodeAt(end - 1);
    if (char !== 32 && char !== 9 && char !== 13) break;
    end--;
  }
  return text.slice(start, end);
}

function scan(text: string): Scan {
  let openFence: Scan["openFence"] = null;
  let boundary = -1;
  let lineStart = 0;
  let titleAwaitingContent = false;
  for (;;) {
    const newline = text.indexOf("\n", lineStart);
    if (newline === -1) break;
    const line = trimLineEnd(text, lineStart, newline);
    if (
      openFence === null &&
      lineStart > 0 &&
      !titleAwaitingContent &&
      LIST_ITEM_START_PATTERN.test(line)
    )
      boundary = lineStart;
    const fenceMatch = FENCE_PATTERN.exec(line);
    if (fenceMatch) {
      const indent = fenceMatch[1]!.length;
      const marker = fenceMatch[2]!;
      if (openFence === null) {
        openFence = { marker, indent };
        titleAwaitingContent = false;
      } else if (
        marker[0] === openFence.marker[0] &&
        marker.length >= openFence.marker.length &&
        indent <= openFence.indent + 3 &&
        line.length === indent + marker.length
      ) {
        // CommonMark:闭合围栏不带 info 串
        openFence = null;
        boundary = newline + 1;
      }
    } else if (openFence === null && BLANK_LINE_PATTERN.test(line) && lineStart > 0) {
      if (!titleAwaitingContent) boundary = newline + 1;
    } else if (openFence === null) {
      if (lineStart > 0 && !titleAwaitingContent && TOP_LEVEL_HEADING_PATTERN.test(line))
        boundary = lineStart;
      titleAwaitingContent = SECTION_TITLE_PATTERN.test(line);
    }
    lineStart = newline + 1;
  }
  return { text, lineStart, openFence, boundary, titleAwaitingContent };
}

/**
 * 把流式文本切成"可以先给客户端看的"(ready)和"还在写的"(rest)。只放行写完的行:
 * 空行、闭合的围栏、顶层标题、列表项开头处;没闭合的围栏整个留着;标题等后面有内容再放。
 */
export function splitBufferedText(text: string): { ready: string; rest: string } {
  const result = scan(text);
  let boundary = result.boundary;
  if (result.openFence === null && result.lineStart > 0 && !result.titleAwaitingContent) {
    PARTIAL_LIST_ITEM_START_PATTERN.lastIndex = result.lineStart;
    if (PARTIAL_LIST_ITEM_START_PATTERN.test(text)) boundary = result.lineStart;
  }
  return boundary === -1
    ? { ready: "", rest: text }
    : { ready: text.slice(0, boundary), rest: text.slice(boundary) };
}
