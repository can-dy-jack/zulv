import hljs from "highlight.js/lib/common";

/** 超过这么大就不高亮(highlight.js 对大文件很慢),只按纯文本显示。 */
export const MAX_HIGHLIGHT_CHARS = 400_000;

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** 文件名 → highlight.js 认得的语言(扩展名就是它的别名,比如 ts / tsx / py / md);认不出是 null。 */
export function languageForFile(path: string): string | null {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name === "Dockerfile") return "dockerfile";
  if (name === "Makefile") return "makefile";
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  const extension = name.slice(dot + 1).toLowerCase();
  return hljs.getLanguage(extension) === undefined ? null : extension;
}

/**
 * 文件内容 → 行数和高亮后的 HTML(highlight.js 的输出,文本已转义;认不出语言或太大时只转义)。
 * 末尾的换行不算多一行。
 */
export function renderFile(path: string, content: string): { lines: number; html: string } {
  const text = content.endsWith("\n") ? content.slice(0, -1) : content;
  const lines = text === "" ? 1 : text.split("\n").length;
  const language = content.length > MAX_HIGHLIGHT_CHARS ? null : languageForFile(path);
  const html =
    language === null
      ? escapeHtml(text)
      : hljs.highlight(text, { language, ignoreIllegals: true }).value;
  return { lines, html };
}

/** 一段代码按文件名认出的语言高亮成 HTML(diff 里按行、按 hunk 用);认不出语言或太长返回 null。 */
export function highlightText(path: string, text: string): string | null {
  if (text.length > MAX_HIGHLIGHT_CHARS) return null;
  const language = languageForFile(path);
  if (language === null) return null;
  return hljs.highlight(text, { language, ignoreIllegals: true }).value;
}
