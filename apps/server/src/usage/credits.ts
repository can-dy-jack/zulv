import type { CreditAmount, UsageCreditTotals, UsageSummaryParams } from "@zulv/contracts";
import type { AdapterEvent } from "@zulv/provider-core/server/adapter";
import { usageModelKey, type ModelPricing, type UsageRecord } from "@zulv/usage";
import type { Db } from "../persistence/db.ts";
import { getRun, getThread } from "../orchestration/projection.ts";
import { creditPrice, creditPricing, SHOWN_CREDITS } from "./creditRates.ts";

export type TurnCreditsEvent = Extract<AdapterEvent, { type: "turn.credits" }>;

/** 点数统计里的模型名:`<provider>/<模型>`(Kiro 的 `auto` 也算一个);不知道模型写 `unknown`。 */
export const creditModelKey = (provider: string, model: string): string =>
  `${provider}/${model === "" ? "unknown" : model}`;

/**
 * 记一个回合用掉的点数(`turn.credits` 的增量口径,Kiro;会话累计口径的先经 `recordSessionCredits` 做差)。一个回合可能报好几次(每次 prompt 回合一次),
 * 按 (run, 单位) 累加。模型取 run 记下的(用户选的,没选就是会话报的默认模型),项目从线程补。
 * 和 `usage_records` 一样不随线程删除;失败只警告,不影响回合。
 */
export function recordTurnCredits(
  db: Db,
  threadId: string,
  agentId: string,
  provider: string,
  event: TurnCreditsEvent,
  now: () => number = Date.now,
): void {
  try {
    const run = getRun(db, event.runId);
    const thread = getThread(db, threadId);
    const insert = db.prepare(
      `INSERT INTO run_credits
        (run_id, unit, thread_id, agent_id, provider, model_id, project_id, run_kind, unit_plural, amount, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
          provider,
          run?.modelId ?? run?.defaultModelId ?? "",
          thread?.projectId ?? null,
          run?.kind === "compact" ? "compact" : "message",
          credit.unitPlural ?? null,
          credit.amount,
          now(),
        );
  } catch (error) {
    console.warn("could not record turn credits:", error instanceof Error ? error.message : error);
  }
}

/** 报点数的那个 agent 会话:`id` 是 provider 自己的会话 id,`fresh` 是这次新开的(不是接回 / 复制来的)。 */
export interface CreditSession {
  readonly id: string;
  readonly fresh: boolean;
}

/** 浮点误差以下的差当作没花。 */
const CREDIT_EPSILON = 1e-9;

/**
 * 会话累计口径的点数(`sessionTotal: true`,Qoder 在每个 prompt 响应里报会话到目前为止的累计):
 * 和这个会话上一次报的累计(`credit_session_totals`)做差,差才是这一回合用掉的,再交给 `recordTurnCredits`。
 * 基线:记过的用记下的;没记过时,新开的会话从 0 算起;接回或复制来的会话(包括这个功能上线前开的)
 * 不知道以前花了多少,这一次只记下基线、不算(和 `runMetrics` 处理自报金额一样,少算一回合也不把历史算进来)。
 * 累计只增不减:插话的 prompt 和主 prompt 的响应先后不定,比基线小的当作晚到的旧值,不算也不回退基线。
 */
export function recordSessionCredits(
  db: Db,
  threadId: string,
  agentId: string,
  provider: string,
  session: CreditSession,
  event: TurnCreditsEvent,
  now: () => number = Date.now,
): void {
  const deltas: Array<TurnCreditsEvent["credits"][number]> = [];
  try {
    const read = db.prepare(
      "SELECT total FROM credit_session_totals WHERE agent_id = ? AND session_id = ? AND unit = ?",
    );
    const write = db.prepare(
      `INSERT INTO credit_session_totals (agent_id, session_id, unit, total, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(agent_id, session_id, unit) DO UPDATE SET
         total = MAX(total, excluded.total), updated_at = excluded.updated_at`,
    );
    for (const credit of event.credits) {
      if (!Number.isFinite(credit.amount) || credit.amount < 0) continue;
      const row = read.get(agentId, session.id, credit.unit) as { total: number } | undefined;
      const previous = row?.total ?? (session.fresh ? 0 : null);
      write.run(agentId, session.id, credit.unit, credit.amount, now());
      if (previous === null) continue;
      const delta = credit.amount - previous;
      if (delta > CREDIT_EPSILON) deltas.push({ ...credit, amount: delta });
    }
  } catch (error) {
    console.warn(
      "could not record session credits:",
      error instanceof Error ? error.message : error,
    );
    return;
  }
  if (deltas.length > 0)
    recordTurnCredits(
      db,
      threadId,
      agentId,
      provider,
      { type: "turn.credits", runId: event.runId, credits: deltas },
      now,
    );
}

interface StoredCreditRow {
  run_id: string;
  thread_id: string;
  agent_id: string;
  provider: string;
  model_id: string;
  project_id: string | null;
  run_kind: string;
  amount: number;
  recorded_at: number;
}

const only = (list: ReadonlyArray<string> | undefined): Set<string> | null =>
  list === undefined ? null : new Set(list);

/**
 * 点数记录换成用量统计的记录(`UsageRecord`):点数放在 `input` 里、其余 token 为 0,模型是
 * `<provider>/<模型>`,这样用量页的汇总、图表、透视都能原样用;金额由 `creditPricing` 按每点价格算(估算)。
 * 筛选的口径和 token 那边一样:不给是全选,项目和模型的 "" 是未知(点数的模型不会是空的)。
 */
export function readCreditUsage(
  db: Db,
  params: Pick<UsageSummaryParams, "from" | "to" | "agentIds" | "projectIds" | "modelIds">,
) {
  const agents = only(params.agentIds);
  const projects = only(params.projectIds);
  const models = only(params.modelIds);
  const rows = db
    .prepare(
      `SELECT * FROM run_credits WHERE recorded_at >= ? AND recorded_at <= ? AND ${SHOWN_CREDITS}`,
    )
    .all(params.from, params.to) as unknown as StoredCreditRow[];
  const records = rows
    .map((row): UsageRecord => ({
      runId: row.run_id,
      threadId: row.thread_id,
      projectId: row.project_id,
      agentId: row.agent_id,
      modelId: creditModelKey(row.provider, row.model_id),
      thinkingLevel: null,
      runKind: row.run_kind === "compact" ? "compact" : "message",
      origin: null,
      costUsd: null,
      recordedAt: row.recorded_at,
      input: row.amount,
      cacheRead: 0,
      cacheWrite: 0,
      output: 0,
      reasoning: 0,
    }))
    .filter(
      (record) =>
        (agents === null || agents.has(record.agentId)) &&
        (projects === null || projects.has(record.projectId ?? "")) &&
        (models === null || models.has(usageModelKey(record) ?? "")),
    );
  const distinct = (sql: string) =>
    db.prepare(sql).all() as unknown as Array<Record<string, string | null>>;
  const span = db
    .prepare(
      `SELECT MIN(recorded_at) AS first, MAX(recorded_at) AS last FROM run_credits WHERE ${SHOWN_CREDITS}`,
    )
    .get() as unknown as { first: number | null; last: number | null };
  return {
    records,
    agents: distinct(`SELECT DISTINCT agent_id AS value FROM run_credits WHERE ${SHOWN_CREDITS}`)
      .map((row) => row["value"])
      .filter((id): id is string => typeof id === "string"),
    models: [
      ...new Set(
        distinct(`SELECT DISTINCT provider, model_id FROM run_credits WHERE ${SHOWN_CREDITS}`).map(
          (row) =>
            usageModelKey({
              modelId: creditModelKey(row["provider"] ?? "", row["model_id"] ?? ""),
            }) ?? "",
        ),
      ),
    ].sort(),
    projectIds: distinct(
      `SELECT DISTINCT project_id AS value FROM run_credits WHERE ${SHOWN_CREDITS}`,
    ).map((row) => row["value"] ?? null),
    coverage: { first: span.first, last: span.last },
  };
}

/** 点数记录的查价:模型名的第一段就是 provider,按它的每点价格算;没有价格的是未定价。 */
export function creditPricingResolver(db: Db): (model: string) => ModelPricing | null {
  const cache = new Map<string, ModelPricing | null>();
  return (model) => {
    const provider = model.split("/")[0] ?? "";
    if (!cache.has(provider)) {
      const price = creditPrice(db, provider);
      cache.set(provider, price === null ? null : creditPricing(price));
    }
    return cache.get(provider) ?? null;
  };
}

/**
 * 主页面要的:同样的时间、Agent、项目筛选下点数那部分的合计和折算金额。同时记到 token 的回合
 * 主页面已经按 token 算过钱,这里不再算一遍。
 */
export function creditTotalsOf(db: Db, params: UsageSummaryParams): UsageCreditTotals {
  const available =
    db.prepare(`SELECT 1 FROM run_credits WHERE ${SHOWN_CREDITS} LIMIT 1`).get() !== undefined;
  if (!available) return { available, credits: 0, costUsd: 0, turns: 0 };
  // 模型筛选是 token 那边的模型,和点数的 `<provider>/<模型>` 对不上:选了模型就按选中的过滤(通常一条也不剩)
  const { records } = readCreditUsage(db, params);
  const resolve = creditPricingResolver(db);
  const hasTokens = db.prepare("SELECT 1 FROM usage_records WHERE run_id = ? LIMIT 1");
  let credits = 0;
  let costUsd = 0;
  const runs = new Set<string>();
  for (const record of records) {
    if (hasTokens.get(record.runId) !== undefined) continue;
    credits += record.input;
    runs.add(record.runId);
    const pricing = record.modelId === null ? null : resolve(record.modelId);
    if (pricing !== null) costUsd += (record.input * pricing.inputPerMillionUsd) / 1_000_000;
  }
  return { available, credits, costUsd, turns: runs.size };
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
        `SELECT run_id, unit, unit_plural, amount FROM run_credits WHERE thread_id = ? AND ${SHOWN_CREDITS} ORDER BY recorded_at`,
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
