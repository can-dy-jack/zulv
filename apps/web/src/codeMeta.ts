// 围栏第一行(开围栏 + info 串),允许前面有缩进或引用前缀 `>`。
const INFO_LINE = /^[ \t>]*(`{3,}|~{3,})[ \t]*([^`\n]*)/;
// info 串里的文件名:title="..." / title='...' / title=bare,或 VitePress 风格的 [file name]。
// 裸词(如行高亮的 {1,3-4})不认。
const TITLE_ATTR = /(?:^|\s)title\s*=\s*(?:"([^"\n]*)"|'([^'\n]*)'|([^\s]+))/;
const TITLE_BRACKET = /\[([^\]\n]+)\]/;

/**
 * 围栏代码块 info 串里的文件名;`source` 是这一块围栏的完整源码(含开/闭围栏行),只看第一行。
 * 没有 title 时返回 null。
 */
export function codeFenceTitle(source: string): string | null {
  const info = INFO_LINE.exec(source)?.[2];
  if (info === undefined) return null;
  const attr = TITLE_ATTR.exec(info);
  if (attr !== null) return (attr[1] ?? attr[2] ?? attr[3]) || null;
  return TITLE_BRACKET.exec(info)?.[1]?.trim() || null;
}

/** 下载用的文件名:title 只留 basename 并去掉路径分隔和非法字符;没有 title 时按语言给一个扩展名。 */
export function codeDownloadName(title: string | null, language: string | null): string {
  const base = title
    ?.split(/[\\/]/)
    .pop()
    ?.replace(/[<>:"|?*\p{Cc}]/gu, "")
    .trim();
  if (base) return base;
  const ext = language !== null && /^[a-z0-9#+-]+$/i.test(language) ? language : "txt";
  return `snippet.${ext}`;
}
