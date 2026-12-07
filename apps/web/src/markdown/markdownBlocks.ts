// 引用式链接定义、脚注、原始 HTML、容器指令、块级数学公式可能把前后块连在一起。
const DOCUMENT_WIDE_SYNTAX = /^ {0,3}(?:\[[^\]\n]+\]:|<[A-Za-z!?/]|:::|\$\$)|\[\^/m;
// 反引号围栏的 info 串里不能再有反引号,所以 "```a``` is inline" 是行内代码。
const FENCE_PATTERN = /^ {0,3}(`{3,}(?![^`\n]*`)|~{3,})/;
// 空行之后这些仍然接着上一块:列表项或缩进内容。
const CONTINUATION_PATTERN = /^(?:[ \t]|(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$))/;

/**
 * 在能关闭所有已打开的块的空行处切开 Markdown,每一段单独渲染的结果和放在整篇里渲染一样。
 * 流式输出时前面的块不再变化,只有最后一块要重新渲染。
 * 文本里有跨块语法(引用式链接、脚注、原始 HTML 等)时返回 null,调用方应整篇渲染。
 */
export function splitMarkdownBlocks(text: string): string[] | null {
  if (text.startsWith("\ufeff") || text.includes("\r") || DOCUMENT_WIDE_SYNTAX.test(text))
    return null;
  const blocks: string[] = [];
  let blockStart = 0;
  let lineStart = 0;
  let fence: string | null = null;
  let fenceIndent = 0;
  let afterBlankLine = false;
  for (const line of text.split("\n")) {
    const opener = FENCE_PATTERN.exec(line)?.[1];
    if (fence !== null) {
      // 缩进围栏左边的行可能结束了包着它的列表项,这里不跟踪,后面不再切分。
      if (/\S/.test(line.slice(0, fenceIndent))) break;
      if (
        opener &&
        opener[0] === fence[0] &&
        opener.length >= fence.length &&
        line.trim() === opener
      )
        fence = null;
    } else if (line.trim() === "") afterBlankLine = true;
    else {
      if (afterBlankLine && lineStart > blockStart && !CONTINUATION_PATTERN.test(line)) {
        blocks.push(text.slice(blockStart, lineStart));
        blockStart = lineStart;
      }
      afterBlankLine = false;
      fence = opener ?? null;
      if (opener) fenceIndent = line.indexOf(opener);
    }
    lineStart += line.length + 1;
  }
  blocks.push(text.slice(blockStart));
  return blocks;
}

/** 围栏代码块在 `source`(这一块的 Markdown)里是否已经写完闭合行;`code` 是解析出的代码(含结尾换行)。 */
export function isClosedCodeFence(source: string, code: string): boolean {
  const opening = /^[ \t>]*(`{3,}|~{3,})/.exec(source)?.[1];
  const closing = /(?:^|\n)[ \t>]*(`{3,}|~{3,})[ \t]*$/.exec(source)?.[1];
  return (
    opening !== undefined &&
    closing !== undefined &&
    opening[0] === closing[0] &&
    closing.length >= opening.length &&
    // 只有真正的闭合行才不会进入解析出的代码,所以源码行数要比代码行数多。
    source.split("\n").length > code.split("\n").length
  );
}
