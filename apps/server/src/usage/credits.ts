import type { CreditAmount } from "@zulv/contracts";
import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import type { Db } from "../persistence/db.ts";
import { getRun } from "../orchestration/projection.ts";

export type TurnCreditsEvent = Extract<AdapterEvent, { type: "turn.credits" }>;

/**
 * 记一个回合用掉的点数(`turn.credits`,现在只有 Kiro)。一个回合可能报好几次(每次 prompt 回合一次),
 * 按 (run, 单位) 累加。和 `usage_records` 一样不随线程删除;失败只警告,不影响回合。
 */
export function recordTurnCredits(
  db: Db,
  threadId: string,
  agentId: string,
  event: TurnCreditsEvent,
  now: () => number = Date.now,
): void {
  try {
    const run = getRun(db, event.runId);
    const insert = db.prepare(
      `INSERT INTO run_credits (run_id, unit, thread_id, agent_id, unit_plural, amount, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, unit) DO UPDATE SET amount = amount + excluded.amount,
         unit_plural = COALESCE(excluded.unit_plural, unit_plural), recorded_at = excluded.recorded_at`,
    );
    for (const credit of event.credits)
      if (Number.isFinite(credit.amount) && credit.amount > 0)
        insert.run(
          event.runId,
          credit.unit,
          threadId,
          run?.agentId ?? agentId,
          credit.unitPlural ?? null,
          credit.amount,
          now(),
        );
  } catch (error) {
    console.warn("could not record turn credits:", error instanceof Error ? error.message : error);
  }
}

interface CreditRow {
  run_id: string;
  unit: string;
  unit_plural: string | null;
  amount: number;
}

const amountOf = (row: Pick<CreditRow, "unit" | "unit_plural">, amount: number): CreditAmount => ({
  amount,
  unit: row.unit,
  ...(row.unit_plural === null ? {} : { unitPlural: row.unit_plural }),
});

/** 一个线程(只算 `alive` 里还在的 run)每个回合和合计用掉的点数,按单位分开。 */
export function threadCreditsOf(
  db: Db,
  threadId: string,
  alive: ReadonlySet<string>,
): {
  readonly total: ReadonlyArray<CreditAmount>;
  readonly byRun: Readonly<Record<string, ReadonlyArray<CreditAmount>>>;
} {
  const rows = (
    db
      .prepare(
        "SELECT run_id, unit, unit_plural, amount FROM run_credits WHERE thread_id = ? ORDER BY recorded_at",
      )
      .all(threadId) as unknown as CreditRow[]
  ).filter((row) => alive.has(row.run_id));
  const byRun: Record<string, CreditAmount[]> = {};
  const totals = new Map<string, { row: CreditRow; amount: number }>();
  for (const row of rows) {
    (byRun[row.run_id] ??= []).push(amountOf(row, row.amount));
    const total = totals.get(row.unit);
    if (total === undefined) totals.set(row.unit, { row, amount: row.amount });
    else total.amount += row.amount;
  }
  return {
    total: [...totals.values()].map(({ row, amount }) => amountOf(row, amount)),
    byRun,
  };
}
