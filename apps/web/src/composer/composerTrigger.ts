/**
 * 光标所在的触发词:`/xxx` 是命令,`@xxx` 是引用文件或文件夹。
 * `rangeStart..rangeEnd` 是选中一项时要换掉的那段。
 */
export interface ComposerTrigger {
  readonly kind: "slash" | "mention";
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/**
 * 光标前、从上一个空白之后到光标的那个词以 `/` 或 `@` 开头时返回它,在草稿的任何位置都算。
 * `/` 词里(含光标后面的部分)`/` 之后还有斜杠的是路径(`/usr/bin`),不算命令;`@` 词就是在找路径,不排除。
 */
export function detectComposerTrigger(text: string, cursor: number): ComposerTrigger | null {
  const end = Math.max(0, Math.min(text.length, cursor));
  let start = end;
  while (start > 0 && !isSpace(text[start - 1])) start -= 1;
  const sigil = text[start];
  if (start === end || (sigil !== "/" && sigil !== "@")) return null;
  if (sigil === "/") {
    let wordEnd = end;
    while (wordEnd < text.length && !isSpace(text[wordEnd])) wordEnd += 1;
    if (/[/\\]/.test(text.slice(start + 1, wordEnd))) return null;
  }
  return {
    kind: sigil === "/" ? "slash" : "mention",
    query: text.slice(start + 1, end),
    rangeStart: start,
    rangeEnd: end,
  };
}

/**
 * 在 `start..end` 处插入 `/` 或 `@`,光标落在符号后面、正好是这个词的词首(前一个字符不是空白时先补一个空格),
 * 所以紧接着 `detectComposerTrigger` 就会弹出对应列表。"+" 菜单里的两个快捷入口用这个。
 */
export function insertComposerTrigger(
  text: string,
  start: number,
  end: number,
  kind: ComposerTrigger["kind"],
): { readonly text: string; readonly cursor: number } {
  const sigil = kind === "slash" ? "/" : "@";
  const before = text.slice(0, start);
  const prefix = before !== "" && !/\s$/.test(before) ? " " : "";
  return {
    text: `${before}${prefix}${sigil}${text.slice(end)}`,
    cursor: start + prefix.length + sigil.length,
  };
}

/** 同一个触发词(种类和位置都相同):Esc 收起之后,继续在这个词里打字不再弹出。 */
export const isSameComposerTrigger = (
  a: ComposerTrigger | null,
  b: ComposerTrigger | null,
): boolean => a !== null && b !== null && a.kind === b.kind && a.rangeStart === b.rangeStart;

/** 把触发词换成 `replacement`;以空格结尾时吞掉后面紧跟的一个空格,免得留两个。返回新草稿和光标位置。 */
export function replaceComposerTrigger(
  text: string,
  trigger: ComposerTrigger,
  replacement: string,
): { readonly text: string; readonly cursor: number } {
  const end =
    replacement.endsWith(" ") && text[trigger.rangeEnd] === " "
      ? trigger.rangeEnd + 1
      : trigger.rangeEnd;
  return {
    text: text.slice(0, trigger.rangeStart) + replacement + text.slice(end),
    cursor: trigger.rangeStart + replacement.length,
  };
}

/**
 * 高亮的那一项:用户在同一个查询下移动过高亮、那一项还在列表里就留着它,否则是第一项。
 * `query` 要带上触发词的种类。
 */
export function activeMenuItemId(input: {
  readonly items: ReadonlyArray<{ readonly id: string }>;
  readonly highlighted: { readonly id: string; readonly query: string } | null;
  readonly query: string;
}): string | null {
  const { items, highlighted, query } = input;
  if (
    highlighted !== null &&
    highlighted.query === query &&
    items.some((item) => item.id === highlighted.id)
  )
    return highlighted.id;
  return items[0]?.id ?? null;
}
