import type { SlashCommand } from "@zulv/contracts";

/** 光标所在的 `/xxx` 词(照 Dispatch 的 composer trigger):`rangeStart..rangeEnd` 是选中命令时要换掉的那段。 */
export interface SlashTrigger {
  readonly query: string;
  readonly rangeStart: number;
  readonly rangeEnd: number;
}

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/**
 * 光标前、从上一个空白之后到光标的那个词以 `/` 开头时返回它,在草稿的任何位置都算。
 * 整个词(含光标后面的部分)里 `/` 之后还有斜杠的是路径(`/usr/bin`),不算。
 */
export function detectSlashTrigger(text: string, cursor: number): SlashTrigger | null {
  const end = Math.max(0, Math.min(text.length, cursor));
  let start = end;
  while (start > 0 && !isSpace(text[start - 1])) start -= 1;
  if (text[start] !== "/" || start === end) return null;
  let wordEnd = end;
  while (wordEnd < text.length && !isSpace(text[wordEnd])) wordEnd += 1;
  if (/[/\\]/.test(text.slice(start + 1, wordEnd))) return null;
  return { query: text.slice(start + 1, end), rangeStart: start, rangeEnd: end };
}

/** 同一个触发词(位置相同):Esc 收起之后,继续在这个词里打字不再弹出。 */
export const isSameSlashTrigger = (a: SlashTrigger | null, b: SlashTrigger | null): boolean =>
  a !== null && b !== null && a.rangeStart === b.rangeStart;

/** 把触发词换成 `replacement`;以空格结尾时吞掉后面紧跟的一个空格,免得留两个。返回新草稿和光标位置。 */
export function replaceSlashTrigger(
  text: string,
  trigger: SlashTrigger,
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
 * `/` 列表的一项。zulv 自己的只有 `/model`(任何位置都能用,选中就打开模型选择)和 `/compact`
 * (只在消息开头、草稿里只有它时;选中补全成 `/compact `,发送时由线程页解析)。agent 的命令只在消息开头
 * 才列出(agent 只认开头的),选中补全成 `/name `,写完参数再发。
 */
export type SlashItem =
  | {
      readonly id: "zulv:model";
      readonly kind: "model";
      readonly name: "model";
      readonly description: string;
    }
  | {
      readonly id: "zulv:compact";
      readonly kind: "compact";
      readonly name: "compact";
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly kind: "agent";
      readonly name: string;
      readonly description: string;
    };

export function buildSlashItems(input: {
  readonly trigger: SlashTrigger;
  readonly draft: string;
  /** 模型选择此刻能打开。 */
  readonly model: boolean;
  /** 线程此刻能压缩(且没有附件)。 */
  readonly compact: boolean;
  readonly agent: ReadonlyArray<SlashCommand>;
  readonly labels: {
    readonly model: string;
    readonly compact: string;
    readonly agentCommand: string;
  };
}): SlashItem[] {
  const { trigger, draft, labels } = input;
  const atPromptStart = trigger.rangeStart === 0;
  const onlyToken = atPromptStart && draft.slice(trigger.rangeEnd).trim() === "";
  const items: SlashItem[] = [
    ...(input.model
      ? [{ id: "zulv:model", kind: "model", name: "model", description: labels.model } as const]
      : []),
    ...(input.compact && onlyToken
      ? [
          {
            id: "zulv:compact",
            kind: "compact",
            name: "compact",
            description: labels.compact,
          } as const,
        ]
      : []),
    // `/compact` 由 zulv 自己接管,agent 报的那条不再列出
    ...(atPromptStart
      ? input.agent
          .filter((command) => command.name !== "compact" && command.name !== "model")
          .map((command) => ({
            id: `agent:${command.name}`,
            kind: "agent" as const,
            name: command.name,
            description: command.description ?? command.input?.hint ?? labels.agentCommand,
          }))
      : []),
  ];
  return searchSlashItems(items, trigger.query);
}

/** 子序列匹配的分数(越小越好);照 Dispatch 的 `scoreSubsequenceMatch`。 */
function scoreSubsequence(value: string, query: string): number | null {
  let queryIndex = 0;
  let first = -1;
  let previous = -1;
  let gaps = 0;
  for (let index = 0; index < value.length; index += 1) {
    if (value[index] !== query[queryIndex]) continue;
    if (first === -1) first = index;
    if (previous !== -1) gaps += index - previous - 1;
    previous = index;
    queryIndex += 1;
    if (queryIndex === query.length) {
      const span = index - first + 1 - query.length;
      return first * 2 + gaps * 3 + span + Math.min(64, value.length - query.length);
    }
  }
  return null;
}

/** 照 Dispatch 的 `scoreQueryMatch`:相等 < 开头 < 词边界 < 包含 < 子序列,后面几档再按位置和长度微调。 */
function scoreMatch(
  value: string,
  query: string,
  bases: {
    readonly exact: number;
    readonly prefix: number;
    readonly boundary: number;
    readonly includes: number;
    readonly fuzzy?: number;
  },
): number | null {
  if (value === "" || query === "") return null;
  if (value === query) return bases.exact;
  const penalty = Math.min(64, Math.max(0, value.length - query.length));
  if (value.startsWith(query)) return bases.prefix + penalty;
  const boundary = ["-", "_", "/", ":", " "]
    .map((marker) => value.indexOf(`${marker}${query}`))
    .filter((index) => index !== -1)
    .map((index) => index + 1);
  if (boundary.length > 0) return bases.boundary + Math.min(...boundary) * 2 + penalty;
  const includes = value.indexOf(query);
  if (includes !== -1) return bases.includes + includes * 2 + penalty;
  if (bases.fuzzy === undefined) return null;
  const fuzzy = scoreSubsequence(value, query);
  return fuzzy === null ? null : bases.fuzzy + fuzzy;
}

/** 按名字(含子序列)和说明过滤排序;空查询保持原来的顺序(zulv 的在前)。同分时 zulv 的在前,再按名字。 */
export function searchSlashItems(items: ReadonlyArray<SlashItem>, rawQuery: string): SlashItem[] {
  const query = rawQuery.trim().replace(/^\/+/, "").toLowerCase();
  if (query === "") return [...items];
  return items
    .flatMap((item) => {
      const scores = [
        scoreMatch(item.name.toLowerCase(), query, {
          exact: 0,
          prefix: 2,
          boundary: 4,
          includes: 6,
          fuzzy: 100,
        }),
        scoreMatch(item.description.toLowerCase(), query, {
          exact: 20,
          prefix: 22,
          boundary: 24,
          includes: 26,
        }),
      ].filter((score): score is number => score !== null);
      if (scores.length === 0) return [];
      const group = item.kind === "agent" ? 1 : 0;
      return [{ item, score: Math.min(...scores), tie: `${group}\0${item.name}` }];
    })
    .sort((a, b) => a.score - b.score || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0))
    .map((entry) => entry.item);
}

/**
 * 高亮的那一项:用户在同一个查询下移动过高亮、那一项还在列表里就留着它,否则是第一项。
 * 照 Dispatch 的 `resolveComposerMenuActiveItemId`。
 */
export function activeSlashItemId(input: {
  readonly items: ReadonlyArray<SlashItem>;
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
