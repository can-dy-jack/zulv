import type { SlashCommand } from "@zulv/contracts";
import type { ComposerTrigger } from "./composerTrigger.ts";

/**
 * `/` 列表的一项。zulv 自己的只有 `/model`(任何位置都能用,选中就打开模型选择)、`/compact`
 * (只在消息开头、草稿里只有它时;选中补全成 `/compact `,发送时由线程页解析)和 `/plan`(只在消息开头,
 * 补全成 `/plan `,发送时由页面解析:只有它是开关计划模式,带说明是开启计划并发出说明)。agent 的命令只在消息开头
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
      readonly id: "zulv:plan";
      readonly kind: "plan";
      readonly name: "plan";
      readonly description: string;
    }
  | {
      readonly id: string;
      readonly kind: "agent";
      readonly name: string;
      readonly description: string;
      /** 参数提示(agent 报的 `input.hint`),显示在命令名后面,也参与搜索。 */
      readonly hint?: string;
      /** 命令从哪来(菜单按它分组)和是用户级还是项目级;agent 没说就没有。 */
      readonly source?: SlashCommand["source"];
      readonly scope?: SlashCommand["scope"];
    };

/** 菜单里的分组顺序;不分来源的(没有 `source`)排在最后。 */
export const SLASH_SOURCES = ["extension", "prompt", "skill"] as const;
const sourceRank = (source: SlashCommand["source"]): number =>
  source === undefined ? SLASH_SOURCES.length : SLASH_SOURCES.indexOf(source);

export function buildSlashItems(input: {
  readonly trigger: ComposerTrigger;
  readonly draft: string;
  /** 模型选择此刻能打开。 */
  readonly model: boolean;
  /** 线程此刻能压缩(且没有附件)。 */
  readonly compact: boolean;
  /** 页面能解析 `/plan`(Provider 没确定不支持计划模式)。 */
  readonly plan?: boolean;
  readonly agent: ReadonlyArray<SlashCommand>;
  readonly labels: {
    readonly model: string;
    readonly compact: string;
    readonly plan?: string;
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
    ...(input.plan === true && atPromptStart
      ? [
          {
            id: "zulv:plan",
            kind: "plan",
            name: "plan",
            description: labels.plan ?? "",
          } as const,
        ]
      : []),
    // `/compact`、`/plan` 由 zulv 自己接管,agent 报的那条不再列出
    ...(atPromptStart
      ? [...input.agent]
          // 按来源分组(同一来源里保持 agent 给的顺序);只有一种来源时顺序不变
          .sort((a, b) => sourceRank(a.source) - sourceRank(b.source))
          .filter(
            (command) =>
              command.name !== "compact" &&
              command.name !== "model" &&
              !(input.plan === true && command.name === "plan"),
          )
          .map((command) => ({
            id: `agent:${command.name}`,
            kind: "agent" as const,
            name: command.name,
            description: command.description ?? labels.agentCommand,
            ...(command.input?.hint ? { hint: command.input.hint } : {}),
            ...(command.source === undefined ? {} : { source: command.source }),
            ...(command.scope === undefined ? {} : { scope: command.scope }),
          }))
      : []),
  ];
  return searchSlashItems(items, trigger.query);
}

/** 子序列匹配的分数(越小越好)。 */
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

/** 查询匹配的分数:相等 < 开头 < 词边界 < 包含 < 子序列,后面几档再按位置和长度微调。 */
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
      const hint = "hint" in item ? item.hint : undefined;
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
        hint === undefined
          ? null
          : scoreMatch(hint.toLowerCase(), query, {
              exact: 30,
              prefix: 32,
              boundary: 34,
              includes: 36,
            }),
      ].filter((score): score is number => score !== null);
      if (scores.length === 0) return [];
      const group = item.kind === "agent" ? 1 : 0;
      return [{ item, score: Math.min(...scores), tie: `${group}\0${item.name}` }];
    })
    .sort((a, b) => a.score - b.score || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0))
    .map((entry) => entry.item);
}
