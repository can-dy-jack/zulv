import type { ThreadSearchResult } from "@zulv/contracts";
import { findOccurrences } from "@zulv/shared/textFind";
import type { Db } from "../persistence/db.ts";

/** 最多数这么多个命中(和网页端的 MAX_FIND_MATCHES 一致,再多显示 "1000+")。 */
export const MAX_SEARCH_MATCHES = 1000;

/**
 * 对话内查找(长对话分页后,没加载、没挂载的回合也要找得到):在用户消息和回复的原文里数命中,
 * 匹配规则和网页端相同(`@zulv/shared/textFind`)。网页端对挂着的条目以渲染出来的文字为准,
 * 这里的计数只给还没挂上的条目占位。
 */
export function searchThread(
  db: Db,
  threadId: string,
  query: string,
  max = MAX_SEARCH_MATCHES,
): ThreadSearchResult {
  const rows = db
    .prepare(
      `SELECT turn_item_id, run_id, ordinal, json_extract(payload_json, '$.text') AS text
       FROM projection_turn_items
       WHERE thread_id = ? AND type IN ('user_message', 'assistant_message')
       ORDER BY ordinal, turn_item_id`,
    )
    .all(threadId) as unknown as Array<{
    turn_item_id: string;
    run_id: string;
    ordinal: number;
    text: string | null;
  }>;
  const hits: Array<{ itemId: string; runId: string; ordinal: number; count: number }> = [];
  let total = 0;
  for (const row of rows) {
    const count = findOccurrences(row.text ?? "", query).length;
    if (count === 0) continue;
    if (total >= max) return { hits, truncated: true };
    const kept = Math.min(count, max - total);
    hits.push({ itemId: row.turn_item_id, runId: row.run_id, ordinal: row.ordinal, count: kept });
    total += kept;
    if (kept < count) return { hits, truncated: true };
  }
  return { hits, truncated: false };
}
