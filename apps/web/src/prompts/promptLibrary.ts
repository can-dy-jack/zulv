import type { PromptItem } from "@zulv/contracts";

export type PromptSortMode = "default" | "mostUsed" | "recentlyUpdated" | "title";
export type PromptFilterMode = "all" | "pinned";
/** `null` = 全部分组，`""` = 仅未分组，非空字符串 = 指定分组名。 */
export type PromptGroupFilter = string | null;

export interface PromptFilterOptions {
  readonly filter?: PromptFilterMode;
  readonly group?: PromptGroupFilter;
  readonly tags?: ReadonlyArray<string>;
  readonly sort?: PromptSortMode;
}

export interface PromptFacetCount {
  readonly name: string;
  readonly count: number;
}

export interface HighlightSegment {
  readonly text: string;
  readonly match: boolean;
}

function compareDefault(a: PromptItem, b: PromptItem): number {
  if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
  const aRecent = a.lastUsedAt ?? a.updatedAt;
  const bRecent = b.lastUsedAt ?? b.updatedAt;
  if (aRecent !== bRecent) return bRecent.localeCompare(aRecent);
  if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
  return b.createdAt.localeCompare(a.createdAt);
}

/**
 * 排序提示词：
 * - `default`: 置顶优先，其次按最近使用/最近更新时间倒序（与服务端 SQL 排序口径一致）。
 * - `mostUsed`: 按使用次数倒序，同次数按默认序。
 * - `recentlyUpdated`: 按最近编辑时间倒序。
 * - `title`: 按显示标题字母/本地化顺序。
 */
export function sortPrompts(
  items: ReadonlyArray<PromptItem>,
  mode: PromptSortMode = "default",
): PromptItem[] {
  return [...items].sort((a, b) => {
    switch (mode) {
      case "default":
        return compareDefault(a, b);
      case "mostUsed":
        if (a.useCount !== b.useCount) return b.useCount - a.useCount;
        return compareDefault(a, b);
      case "recentlyUpdated":
        if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
        return compareDefault(a, b);
      case "title": {
        const aTitle = promptDisplayTitle(a, "").toLowerCase();
        const bTitle = promptDisplayTitle(b, "").toLowerCase();
        const diff = aTitle.localeCompare(bTitle);
        return diff !== 0 ? diff : compareDefault(a, b);
      }
    }
  });
}

/** 按空白拆出搜索词（小写、去重）。 */
export function parseSearchTerms(rawQuery: string): string[] {
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of rawQuery.trim().toLowerCase().split(/\s+/)) {
    if (part === "" || seen.has(part)) continue;
    seen.add(part);
    terms.push(part);
  }
  return terms;
}

/** 提取并计数所有非空分组，按分组名排序。 */
export function extractGroups(items: ReadonlyArray<PromptItem>): PromptFacetCount[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const name = item.groupName.trim();
    if (name === "") continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 统计未分组提示词数量。 */
export function countUngrouped(items: ReadonlyArray<PromptItem>): number {
  let count = 0;
  for (const item of items) {
    if (item.groupName.trim() === "") count += 1;
  }
  return count;
}

/** 提取并计数所有标签（忽略大小写归并，保留首次出现写法），按频次倒序、名称升序。 */
export function extractTags(items: ReadonlyArray<PromptItem>): PromptFacetCount[] {
  const map = new Map<string, { name: string; count: number }>();
  for (const item of items) {
    for (const tag of item.tags) {
      const clean = tag.trim();
      if (clean === "") continue;
      const key = clean.toLowerCase();
      const existing = map.get(key);
      if (existing === undefined) map.set(key, { name: clean, count: 1 });
      else existing.count += 1;
    }
  }
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** 比较两个标签数组是否完全一致。 */
export function sameTags(a: ReadonlyArray<string>, b: ReadonlyArray<string>): boolean {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

/** 清洗单个标签输入（去掉前后空白和前导 `#`）。 */
export function cleanTagInput(raw: string): string {
  return raw.trim().replace(/^#+/, "").trim();
}

/**
 * 过滤与排序提示词：
 * - 支持 `filter`（全部 / 仅置顶）、`group`（全部分组 / 未分组 / 指定分组）、`tags`（多标签 AND 过滤）
 * - 搜索词按空白分词，同时匹配标题、正文、分组名与标签（支持 `#tag` 写法）
 * - 命中后在默认排序下优先保留置顶，其次标题命中 > 分组/标签命中 > 正文命中
 */
export function filterPrompts(
  items: ReadonlyArray<PromptItem>,
  rawQuery: string,
  options: PromptFilterOptions = {},
): PromptItem[] {
  const { filter = "all", group = null, tags = [], sort = "default" } = options;
  const requiredTags = tags.map((tag) => tag.toLowerCase());

  const scoped = items.filter((item) => {
    if (filter === "pinned" && !item.pinned) return false;
    if (group !== null && item.groupName !== group) return false;
    if (requiredTags.length > 0) {
      const itemTagSet = new Set(item.tags.map((tag) => tag.toLowerCase()));
      if (!requiredTags.every((tag) => itemTagSet.has(tag))) return false;
    }
    return true;
  });

  const ordered = sortPrompts(scoped, sort);
  const terms = parseSearchTerms(rawQuery);
  if (terms.length === 0) return ordered;

  const scored: Array<{
    readonly item: PromptItem;
    readonly rank: number;
    readonly index: number;
  }> = [];
  for (let index = 0; index < ordered.length; index += 1) {
    const item = ordered[index]!;
    const title = item.title.toLowerCase();
    const content = item.content.toLowerCase();
    const groupLower = item.groupName.toLowerCase();
    const tagsLower = item.tags.map((tag) => tag.toLowerCase());

    const matchesTerm = (term: string): boolean => {
      const bare = term.startsWith("#") ? term.slice(1) : term;
      if (bare === "") return true;
      if (term.startsWith("#")) return tagsLower.some((tag) => tag.includes(bare));
      return (
        title.includes(term) ||
        content.includes(term) ||
        groupLower.includes(term) ||
        tagsLower.some((tag) => tag.includes(term))
      );
    };

    if (!terms.every(matchesTerm)) continue;
    const allInTitle = terms.every((term) => title.includes(term));
    const prefixTitle = title !== "" && title.startsWith(terms[0]!);
    const inMeta = terms.every((term) => {
      const bare = term.startsWith("#") ? term.slice(1) : term;
      return groupLower.includes(bare) || tagsLower.some((tag) => tag.includes(bare));
    });
    const pinRank = sort === "default" ? (item.pinned ? 0 : 10) : 0;
    const rank = pinRank + (prefixTitle ? 0 : allInTitle ? 1 : inMeta ? 2 : 3);
    scored.push({ item, rank, index });
  }
  scored.sort((a, b) => a.rank - b.rank || a.index - b.index);
  return scored.map((entry) => entry.item);
}

/** 把列表拆成“已置顶”和“其他”两组，保持原有顺序。 */
export function partitionPrompts(items: ReadonlyArray<PromptItem>): {
  readonly pinned: ReadonlyArray<PromptItem>;
  readonly others: ReadonlyArray<PromptItem>;
} {
  const pinned: PromptItem[] = [];
  const others: PromptItem[] = [];
  for (const item of items) {
    if (item.pinned) pinned.push(item);
    else others.push(item);
  }
  return { pinned, others };
}

/** 列表主标题：有标题用标题，无标题取正文第一行非空内容。 */
export function promptDisplayTitle(item: PromptItem, fallback: string): string {
  const title = item.title.trim();
  if (title !== "") return title;
  const firstLine = item.content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return firstLine ?? fallback;
}

/** 列表次行摘要：有标题时展示正文；无标题时展示首行之后的非空行（避免和主标题重复）。 */
export function promptPreviewBody(item: PromptItem): string {
  const lines = item.content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (item.title.trim() !== "") return lines.join(" ");
  return lines.slice(1).join(" ");
}

/** 统计正文的字符数和行数（空内容计 0 行）。 */
export function promptStats(content: string): { readonly chars: number; readonly lines: number } {
  if (content === "") return { chars: 0, lines: 0 };
  const chars = content.length;
  const lines = content.split(/\r?\n/).length;
  return { chars, lines };
}

/** 为副本生成标题；原标题为空时保留为空（按正文首行显示）。 */
export function duplicatePromptTitle(title: string, copySuffix: string): string {
  const trimmed = title.trim();
  if (trimmed === "") return "";
  return `${trimmed} ${copySuffix}`.trim().slice(0, 200);
}

/** 把文本按搜索词切成高亮和非高亮片段（忽略大小写，合并重叠区间）。 */
export function highlightSegments(text: string, rawQuery: string): HighlightSegment[] {
  if (text === "") return [];
  const terms = parseSearchTerms(rawQuery)
    .map((term) => (term.startsWith("#") ? term.slice(1) : term))
    .filter((term) => term !== "");
  if (terms.length === 0) return [{ text, match: false }];

  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];
  for (const term of terms) {
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(term, from);
      if (idx === -1) break;
      ranges.push([idx, idx + term.length]);
      from = idx + term.length;
    }
  }
  if (ranges.length === 0) return [{ text, match: false }];

  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && start <= prev[1]) {
      prev[1] = Math.max(prev[1], end);
    } else {
      merged.push([start, end]);
    }
  }

  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const [start, end] of merged) {
    if (start > cursor) segments.push({ text: text.slice(cursor, start), match: false });
    segments.push({ text: text.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments;
}

/** 在当前光标/选区位置插入提示词，返回新草稿和插入后的光标位置。 */
export function insertPromptAtCursor(
  draft: string,
  start: number,
  end: number,
  content: string,
): { readonly text: string; readonly cursor: number } {
  const from = Math.max(0, Math.min(draft.length, start));
  const to = Math.max(from, Math.min(draft.length, end));
  return {
    text: draft.slice(0, from) + content + draft.slice(to),
    cursor: from + content.length,
  };
}
