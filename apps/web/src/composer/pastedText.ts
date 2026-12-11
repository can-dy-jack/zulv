/**
 * 输入框里的长粘贴(报错日志之类)收成一个占位符,发送时再换回原文(照 opencode TUI 的 paste 摘要)。
 * 占位符就是草稿里的一段普通文字(如 `[粘贴的文本 #1 · 45 行]`),原文放在 `Paste` 里;
 * 占位符只按 `Paste.token` 整串匹配,和语言无关,手改坏了就当普通文字。纯函数,方便测试。
 */
export interface Paste {
  readonly id: number;
  /** 草稿里占位符的完整文字(含 `#id`,所以互不相同)。 */
  readonly token: string;
  /** 粘贴的原文。 */
  readonly text: string;
}

export const COLLAPSE_MIN_LINES = 3;
export const COLLAPSE_MIN_CHARS = 500;
/** 一份草稿里收起的原文超过这么多字符就不存进 localStorage(会把配额占满)。 */
export const MAX_PERSISTED_PASTE_CHARS = 200_000;

export function lineCount(text: string): number {
  return text.replace(/\s+$/, "").split(/\r\n|\r|\n/).length;
}

/** 这段粘贴要不要收起:至少 3 行,或至少 500 个字符。 */
export function shouldCollapse(text: string): boolean {
  return lineCount(text) >= COLLAPSE_MIN_LINES || text.length >= COLLAPSE_MIN_CHARS;
}

export const nextPasteId = (pastes: ReadonlyArray<Paste>): number =>
  pastes.reduce((max, paste) => Math.max(max, paste.id), 0) + 1;

/** 把 `token` 放进 `[start, end)`(替换选中的内容),返回新草稿和光标位置(占位符之后)。 */
export function insertToken(
  draft: string,
  start: number,
  end: number,
  token: string,
): { readonly text: string; readonly cursor: number } {
  return {
    text: draft.slice(0, start) + token + draft.slice(end),
    cursor: start + token.length,
  };
}

interface TokenRange {
  readonly paste: Paste;
  readonly start: number;
  readonly end: number;
}

function tokenRanges(draft: string, pastes: ReadonlyArray<Paste>): TokenRange[] {
  const ranges: TokenRange[] = [];
  for (const paste of pastes) {
    const start = draft.indexOf(paste.token);
    if (start !== -1) ranges.push({ paste, start, end: start + paste.token.length });
  }
  return ranges;
}

/** 草稿里还在的那些粘贴,按出现的先后。 */
export const livePastes = (draft: string, pastes: ReadonlyArray<Paste>): Paste[] =>
  tokenRanges(draft, pastes)
    .sort((a, b) => a.start - b.start)
    .map((range) => range.paste);

/** 发送用:把占位符换回原文。一次扫完,所以原文里碰巧有一样的占位符也不会被再展开。 */
export function expandPastes(draft: string, pastes: ReadonlyArray<Paste>): string {
  const live = livePastes(draft, pastes);
  if (live.length === 0) return draft;
  const byToken = new Map(live.map((paste) => [paste.token, paste.text]));
  const pattern = new RegExp(
    live.map((paste) => paste.token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
    "g",
  );
  return draft.replace(pattern, (token) => byToken.get(token) ?? token);
}

/** 只展开其中一个占位符(输入框上的"展开"),光标位置跟着调整。 */
export function expandOne(
  draft: string,
  paste: Paste,
  cursor: number,
): { readonly text: string; readonly cursor: number } {
  const start = draft.indexOf(paste.token);
  if (start === -1) return { text: draft, cursor };
  const end = start + paste.token.length;
  const next = cursor >= end ? cursor + paste.text.length - paste.token.length : cursor;
  return { text: draft.slice(0, start) + paste.text + draft.slice(end), cursor: next };
}

/**
 * 退格 / Delete 碰到占位符整块删掉(它是一个整体,删一半没有意义)。
 * 光标在占位符里面或边上时生效;没有选区才处理,返回 null 表示按原样走。
 */
export function removeTokenAt(
  draft: string,
  pastes: ReadonlyArray<Paste>,
  cursor: number,
  direction: "backward" | "forward",
): { readonly text: string; readonly cursor: number } | null {
  const hit = tokenRanges(draft, pastes).find((range) =>
    direction === "backward"
      ? range.start < cursor && cursor <= range.end
      : range.start <= cursor && cursor < range.end,
  );
  return hit === undefined
    ? null
    : { text: draft.slice(0, hit.start) + draft.slice(hit.end), cursor: hit.start };
}

/** 占位符里的第一行有内容的文字,给"展开"按钮旁边的提示用。 */
export function pastePreview(text: string, max = 80): string {
  const first = text.split(/\r\n|\r|\n/).find((line) => line.trim() !== "") ?? "";
  const trimmed = first.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

/** 读回来的东西不可信(旧版本、手改过):逐项校验。 */
export function parsePastes(value: unknown): Paste[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): Paste[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const { id, token, text } = entry as { id?: unknown; token?: unknown; text?: unknown };
    return typeof id === "number" &&
      Number.isInteger(id) &&
      typeof token === "string" &&
      token !== "" &&
      typeof text === "string"
      ? [{ id, token, text }]
      : [];
  });
}
