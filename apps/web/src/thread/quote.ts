/** 引用回复里的文字进输入框:选区判定和 Markdown 引用格式。 */

/** 可以引用的文字块(助手回复)。 */
export const CITABLE_SELECTOR = "[data-citable]";

/** 每行加 `> `。行首缩进保留(代码),连续空行并成一行。纯函数,方便测试。 */
export function toQuote(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/^\s*\n/, "")
    .trimEnd()
    .replace(/\n(?:[ \t]*\n)+/g, "\n\n")
    .split("\n")
    .map((line) => (line.trim() === "" ? ">" : `> ${line}`))
    .join("\n");
}

/**
 * 选区整个落在同一条回复里时返回那条回复和选区。三击选最后一段时,选区的终点会落到回复外面
 * (下一个块的开头),多出来的部分没有文字,裁掉后照样算。
 */
export function citableRange(range: Range): { host: HTMLElement; range: Range } | null {
  const start = range.startContainer;
  const element = start instanceof Element ? start : start.parentElement;
  const host = element?.closest<HTMLElement>(CITABLE_SELECTOR);
  if (host == null) return null;
  if (host.contains(range.endContainer)) return { host, range };
  const clipped = range.cloneRange();
  clipped.setEnd(host, host.childNodes.length);
  return clipped.toString().trim() === range.toString().trim() ? { host, range: clipped } : null;
}
