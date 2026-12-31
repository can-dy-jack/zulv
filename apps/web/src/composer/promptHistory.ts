import { RUN_DIGEST_LEAD_MAX, type Run, type RunDigest, type TurnItem } from "@zulv/contracts";

/** 输入框里按 ↑ 能召回的一条消息;`id` 用来记住翻到了哪条(早期回合加载进来后下标会变)。 */
export interface PromptHistoryEntry {
  readonly id: string;
  readonly text: string;
}

/** 早期回合的摘要正文到了上限:可能被截过,要加载整个回合才能召回。 */
const isCut = (text: string) => text.length >= RUN_DIGEST_LEAD_MAX;

export const cutRunIds = (olderRuns: ReadonlyArray<RunDigest>): string[] =>
  olderRuns.flatMap(({ runId, lead }) =>
    lead?.type === "user_message" && isCut(lead.text) ? [runId] : [],
  );

/**
 * 对话里用户发过的消息,从旧到新:早期回合的摘要、已加载的条目、排队中的消息。
 * 被截过的摘要和空消息不算,连续相同的只留最新一条。
 */
export function promptHistory(
  olderRuns: ReadonlyArray<RunDigest>,
  items: ReadonlyArray<TurnItem>,
  queuedRuns: ReadonlyArray<Run>,
): PromptHistoryEntry[] {
  const leads = olderRuns.flatMap(({ lead }) => (lead === null || isCut(lead.text) ? [] : [lead]));
  const sent = [...leads, ...items]
    .filter((item) => item.type === "user_message")
    .map(({ id, text }) => ({ id, text }));
  const queued = queuedRuns.map((run) => ({ id: run.id, text: run.queuedText ?? "" }));
  const all = [...sent, ...queued].filter((entry) => entry.text.trim() !== "");
  return all.filter((entry, index) => entry.text !== all[index + 1]?.text);
}

/**
 * 往旧(`older`)或往新翻一步。`currentId` 为 null 表示还没在翻。
 * 返回 null 表示这个键不归历史管;`"end"` 表示翻过了最新一条,回到空框。
 */
export function stepPromptHistory(
  entries: ReadonlyArray<PromptHistoryEntry>,
  currentId: string | null,
  direction: "older" | "newer",
): PromptHistoryEntry | "end" | null {
  const index = entries.findIndex((entry) => entry.id === currentId);
  if (direction === "newer") return index === -1 ? null : (entries[index + 1] ?? "end");
  if (index === -1) return entries.at(-1) ?? null;
  // 已经是最旧的一条:停在这里
  return entries[Math.max(index - 1, 0)]!;
}
