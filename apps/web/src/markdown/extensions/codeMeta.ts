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

const LINE_RANGE = /\{([^{}]*)\}/g;
const LINE_PART = /^(\d+)(?:-(\d+))?$/;

/**
 * 围栏 info 串里的行高亮范围(```` ```ts {1,3-5} ````),返回 [from, to] 区间列表(未合并、未裁剪)。
 * 先剥掉 title="..." 再扫描 {},避免文件名里的花括号被当成行号。
 */
export function codeFenceLines(source: string): ReadonlyArray<readonly [number, number]> {
  const info = INFO_LINE.exec(source)?.[2];
  if (info === undefined) return [];
  const rest = info.replace(TITLE_ATTR, " ");
  const ranges: [number, number][] = [];
  for (const match of rest.matchAll(LINE_RANGE)) {
    for (const part of (match[1] ?? "").split(",")) {
      const hit = LINE_PART.exec(part.trim());
      if (hit === null) continue;
      const from = Number(hit[1]);
      const to = hit[2] === undefined ? from : Number(hit[2]);
      if (from >= 1 && to >= from) ranges.push([from, to]);
    }
  }
  return ranges;
}

/** 代码块里带底色的行区间(mergeLineRanges 内部会就地合并,from/to 不 readonly)。 */
export interface LineRange {
  from: number;
  to: number;
  readonly kind: "highlight" | "added" | "removed";
}

/** 按起点排序,同 kind 且相邻(或重叠)的区间合并,减少背景层数。 */
export function mergeLineRanges(ranges: readonly LineRange[]): LineRange[] {
  const sorted = [...ranges].sort((a, b) => a.from - b.from || a.to - b.to);
  const merged: LineRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && last.kind === range.kind && range.from <= last.to + 1) {
      last.to = Math.max(last.to, range.to);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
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
