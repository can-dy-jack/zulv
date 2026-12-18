import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import type { Db } from "../persistence/db.ts";
import { getRun, getThread } from "../orchestration/projection.ts";

export type TurnUsageEvent = Extract<AdapterEvent, { type: "turn.usage" }>;
type Part = TurnUsageEvent["parts"][number];

/** 同一个模型名的几项合成一项(主键是 (run, 模型),重复的会被当成已经记过而丢掉)。 */
function mergeByModel(parts: ReadonlyArray<{ model: string; part: Part }>) {
  const merged = new Map<string, { model: string; part: Part }>();
  for (const entry of parts) {
    const previous = merged.get(entry.model);
    if (previous === undefined) {
      merged.set(entry.model, entry);
      continue;
    }
    const a = previous.part;
    const b = entry.part;
    const cost =
      a.costUsd === undefined && b.costUsd === undefined
        ? {}
        : { costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0) };
    merged.set(entry.model, {
      model: entry.model,
      part: {
        tokens: {
          input: a.tokens.input + b.tokens.input,
          cacheRead: a.tokens.cacheRead + b.tokens.cacheRead,
          cacheWrite: a.tokens.cacheWrite + b.tokens.cacheWrite,
          output: a.tokens.output + b.tokens.output,
          reasoning: a.tokens.reasoning + b.tokens.reasoning,
        },
        ...cost,
      },
    });
  }
  return [...merged.values()];
}

/**
 * 记一个回合的用量(每个 run 按模型一行,(`run_id`, 模型) 幂等)。归属(项目、强度、run 类型)在写入时从投影里补全;
 * 查不到 run(被回退或删除了)就只记会话层给的 agent,项目为空。
 * 模型:agent 给了按模型的拆分就用它的名字(那是实际用的模型);只有合计时按 zulv 记录的(线程选的、agent 默认的),
 * 都没有才用 agent 自己说的。统计是旁路:任何失败只警告,绝不影响回合收尾。
 */
export function recordTurnUsage(
  db: Db,
  threadId: string,
  agentId: string,
  event: TurnUsageEvent,
  now: () => number = Date.now,
): void {
  try {
    const run = getRun(db, event.runId);
    const thread = getThread(db, threadId);
    const fallbackModel = run?.modelId ?? run?.defaultModelId ?? null;
    const rows = mergeByModel(
      event.parts.map((part) => ({
        model: (event.byModel ? part.model : (fallbackModel ?? part.model)) ?? "",
        part,
      })),
    );
    const insert = db.prepare(
      `INSERT OR IGNORE INTO usage_records
        (run_id, model_id, thread_id, project_id, agent_id, thinking_level, run_kind, origin,
         input, cache_read, cache_write, output, reasoning, cost_usd, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const recordedAt = now();
    db.exec("SAVEPOINT usage_record");
    try {
      for (const { model, part } of rows) {
        insert.run(
          event.runId,
          model,
          threadId,
          thread?.projectId ?? null,
          run?.agentId ?? agentId,
          run?.thinkingLevel ?? null,
          run?.kind === "compact" ? "compact" : "message",
          run?.origin ?? null,
          part.tokens.input,
          part.tokens.cacheRead,
          part.tokens.cacheWrite,
          part.tokens.output,
          part.tokens.reasoning,
          part.costUsd ?? null,
          recordedAt,
        );
      }
      db.exec("RELEASE usage_record");
    } catch (error) {
      db.exec("ROLLBACK TO usage_record");
      db.exec("RELEASE usage_record");
      throw error;
    }
  } catch (error) {
    console.warn("usage: failed to record a turn", error instanceof Error ? error.message : error);
  }
}
