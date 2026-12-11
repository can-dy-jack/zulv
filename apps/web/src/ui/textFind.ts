import { createContext } from "react";

/**
 * 对话内查找的文字匹配(照 Dispatch 的 threadSearch):不区分大小写,偏移量对应原文。
 * 小写后长度会变的字符(如 İ)保持原样,不让偏移错位;直引号也能找到弯引号(输入法常打出 ’)。
 */
const foldCharacters = (text: string) => text.replace(/ς/g, "σ").replace(/[‘’]/g, "'");

function foldCase(text: string): string {
  const lowered = foldCharacters(text.toLowerCase());
  if (lowered.length === text.length) return lowered;
  let folded = "";
  for (const character of text) {
    const loweredCharacter = foldCharacters(character.toLowerCase());
    folded += loweredCharacter.length === character.length ? loweredCharacter : character;
  }
  return folded;
}

/** 查找词在文字里每次出现的起点(不重叠)。 */
export function findOccurrences(text: string, query: string): number[] {
  const offsets: number[] = [];
  if (text.length === 0 || query.length === 0) return offsets;
  const foldedText = foldCase(text);
  const foldedQuery = foldCase(query);
  for (let cursor = 0; cursor <= foldedText.length - foldedQuery.length;) {
    const offset = foldedText.indexOf(foldedQuery, cursor);
    if (offset === -1) break;
    offsets.push(offset);
    cursor = offset + foldedQuery.length;
  }
  return offsets;
}

export const hasOccurrence = (text: string, query: string): boolean =>
  query.length > 0 && foldCase(text).includes(foldCase(query));

/** 上一个 / 下一个:首尾相接。 */
export function stepIndex(index: number, total: number, delta: number): number {
  if (total <= 0) return 0;
  const clamped = Math.min(Math.max(0, Math.trunc(index)), total - 1);
  return (((clamped + delta) % total) + total) % total;
}

/** 正在生效的查找词;"" = 没在查找。被收起的内容(长消息、长代码块)有命中时据此展开。 */
export const FindQueryContext = createContext("");
