import type { PromptWordsResult } from "@zulv/contracts";
import { countPromptWords } from "@zulv/usage";
import { add_word, cut, initSync } from "jieba-wasm/web";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Db } from "../persistence/db.ts";

const DAY_MS = 86_400_000;
const WASM = "jieba_rs_wasm_bg.wasm";
/** jieba 词典里没有、写提示词时又常用的词。 */
const EXTRA_WORDS = ["提示词", "智能体", "工作树"];

let loaded = false;

/** 分词器带着几 MB 的词典,第一次打开词云才加载。 */
function segmentHan(text: string): string[] {
  if (!loaded) {
    // 打包后 WASM 和 server/bin.mjs 同目录(见 apps/desktop/scripts/package.mjs),从源码跑时在依赖包里
    const packaged = join(dirname(fileURLToPath(import.meta.url)), WASM);
    const path = existsSync(packaged)
      ? packaged
      : join(dirname(createRequire(import.meta.url).resolve("jieba-wasm/web")), WASM);
    initSync({ module: readFileSync(path) });
    for (const word of EXTRA_WORDS) add_word(word);
    loaded = true;
  }
  return cut(text, true);
}

interface Row {
  readonly text: string;
  readonly sent_at: string;
  readonly parallel_group: string | null;
}

/** 现有对话里用户发过的消息(删掉的对话不算),按词统计。 */
export function promptWords(db: Db, days?: number, now = Date.now()): PromptWordsResult {
  const since = days === undefined ? "" : new Date(now - days * DAY_MS).toISOString();
  const rows = db
    .prepare(
      `SELECT json_extract(i.payload_json, '$.text') AS text,
              json_extract(i.payload_json, '$.updatedAt') AS sent_at,
              json_extract(t.payload_json, '$.parallelGroup') AS parallel_group
       FROM projection_turn_items i JOIN projection_threads t ON t.thread_id = i.thread_id
       WHERE i.type = 'user_message' AND json_extract(i.payload_json, '$.updatedAt') >= ?`,
    )
    .all(since) as unknown as Row[];
  const seen = new Set<string>();
  const prompts: string[] = [];
  for (const { text, sent_at, parallel_group } of rows) {
    // 同一次发送只算一次:分支复制过来的历史(时间和内容都一样)、并行方案各发的那一份
    const keys = [`${sent_at}\0${text}`];
    if (parallel_group !== null) keys.push(`${parallel_group}\0${text}`);
    if (!keys.some((key) => seen.has(key))) prompts.push(text);
    for (const key of keys) seen.add(key);
  }
  return countPromptWords(prompts, segmentHan);
}
