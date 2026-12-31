import type { ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { getThread } from "../src/orchestration/projection.ts";
import { createContextInspector } from "../src/usage/contextInspect.ts";
import { creditProviderOf } from "../src/usage/creditRates.ts";
import { recordTurnUsage } from "../src/usage/recorder.ts";
import { ensureUsageSchema } from "../src/usage/schema.ts";
import {
  FAKE_AGENT,
  FAKE_PI,
  createThread,
  fakeAgentAdapter,
  fakePiAdapter,
  id,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(flags: string[]) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...flags])),
  });
  cores.push(core);
  return core;
}

const idle = (p: ThreadProjection) =>
  p.runs.length > 0 &&
  p.runs.every((r) => !["starting", "running", "waiting", "queued"].includes(r.status));

const rows = (core: Core) =>
  core.db.prepare("SELECT * FROM usage_records ORDER BY recorded_at").all() as Array<
    Record<string, unknown>
  >;

const range = () => ({ from: 0, to: Date.now() + 1000, tzOffsetMinutes: 0 });

describe("usage statistics (fake ACP agent)", () => {
  it("records the token usage of a finished turn and summarizes it", async () => {
    const core = start(["--turn-usage"]);
    const { threadId, project } = createThread(core);
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, idle);

    expect(rows(core)).toMatchObject([
      {
        run_id: command.runId,
        thread_id: threadId,
        project_id: project.id,
        run_kind: "message",
        model_id: "fake-fast",
        input: 603,
        cache_read: 72_448,
        cache_write: 0,
        output: 492,
        reasoning: 324,
        cost_usd: null,
      },
    ]);

    const summary = core.usage.summary(range());
    expect(summary.totals).toMatchObject({ turns: 1, totalTokens: 73_543, reasoning: 324 });
    // fake-model 没有价目:不按 0 计
    expect(summary.totals.costUsd).toBe(0);
    expect(summary.totals.unpricedTokens).toBe(73_543);
    expect(summary.byProject).toMatchObject([{ key: project.id, turns: 1 }]);
    expect(summary.filters.projects).toEqual([
      { id: project.id, name: project.name, removed: false },
    ]);
    expect(summary.coverage.first).not.toBeNull();
    expect(summary.uncounted).toEqual([]);
    // 范围从第一条记录起算,from 是 0 也不会把横轴拉到 1970 年
    expect(summary.series.buckets.length).toBeLessThanOrEqual(24);
    expect(summary.series.cells).toMatchObject([
      { agentId: "acp", projectId: project.id, totalTokens: 73_543, unpricedTokens: 73_543 },
    ]);
    expect(summary.series.buckets).toContain(summary.series.cells[0]!.bucket);
    expect(core.usage.summary({ ...range(), agentIds: ["nobody"] }).totals.turns).toBe(0);
  });

  it("splits a turn by the models the agent reports, counts the run once and prices each model", async () => {
    const core = start(["--turn-usage-models"]);
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, idle);

    expect(
      rows(core).map(({ run_id, model_id, input, cache_read, cache_write, output, reasoning }) => ({
        run_id,
        model_id,
        input,
        cache_read,
        cache_write,
        output,
        reasoning,
      })),
    ).toEqual([
      {
        run_id: command.runId,
        model_id: "claude-sonnet-5[1m]",
        input: 1000,
        cache_read: 4000,
        cache_write: 200,
        output: 300,
        reasoning: 0,
      },
      {
        run_id: command.runId,
        model_id: "claude-haiku-4-5",
        input: 700,
        cache_read: 300,
        cache_write: 0,
        output: 210,
        reasoning: 0,
      },
    ]);

    const summary = core.usage.summary(range());
    // 两个模型,一个回合;总数是两个模型之和,比主循环的 `usage` 多
    expect(summary.totals).toMatchObject({ turns: 1, totalTokens: 6710, unpricedTokens: 0 });
    expect(summary.byAgent).toMatchObject([{ turns: 1, totalTokens: 6710 }]);
    expect(
      summary.byModel.map(({ key, turns, totalTokens }) => ({ key, turns, totalTokens })),
    ).toEqual([
      { key: "claude-sonnet-5", turns: 1, totalTokens: 5500 },
      { key: "claude-haiku-4-5", turns: 1, totalTokens: 1210 },
    ]);
    const usd =
      (1000 * 2 + 4000 * 0.2 + 200 * 2.5 + 300 * 10) / 1e6 + (700 * 1 + 300 * 0.1 + 210 * 5) / 1e6;
    expect(summary.totals.costUsd).toBeCloseTo(usd, 10);
    expect([...summary.filters.models].sort()).toEqual(["claude-haiku-4-5", "claude-sonnet-5"]);

    // 只看子 agent 用的那个模型:只算它的 token,这个回合仍算一个
    const haiku = core.usage.summary({ ...range(), modelIds: ["claude-haiku-4-5"] });
    expect(haiku.totals).toMatchObject({ turns: 1, totalTokens: 1210 });
    const patterns = core.usage.patterns({ ...range(), modelIds: ["claude-haiku-4-5"] });
    expect(patterns.totals).toEqual(haiku.totals);
    expect(patterns.days).toHaveLength(1);
    expect(patterns.from).toBe(patterns.days[0]?.date);
    expect(patterns.filters).toEqual(haiku.filters);
    expect(patterns.hours.filter((hour) => hour.turns)).toMatchObject([haiku.totals]);
  });

  it("reads deepseek-acp 0.14.0's per-model usage, cache writes included under their field name", async () => {
    const core = start(["--turn-usage-deepseek"]);
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, idle);

    expect(
      rows(core).map(({ run_id, model_id, input, cache_read, cache_write, output, reasoning }) => ({
        run_id,
        model_id,
        input,
        cache_read,
        cache_write,
        output,
        reasoning,
      })),
    ).toEqual([
      {
        run_id: command.runId,
        model_id: "deepseek-v4-pro",
        input: 1000,
        cache_read: 4000,
        cache_write: 200,
        output: 300,
        reasoning: 120,
      },
    ]);

    const summary = core.usage.summary(range());
    // 一个模型一个回合;思考是输出的子集不另加。deepseek-v4-pro 只要 LiteLLM 兜底价
    // (输入 1.32、输出 3.96、缓存读 0.044 美元/百万 token,缓存写没有单独价、按输入价)
    expect(summary.totals).toMatchObject({ turns: 1, totalTokens: 5500, reasoning: 120 });
    const usd = (1000 * 1.32 + 4000 * 0.044 + 200 * 1.32 + 300 * 3.96) / 1e6;
    expect(summary.totals.costUsd).toBeCloseTo(usd, 10);
    expect(summary.totals.unpricedTokens).toBe(0);
    expect(
      summary.byModel.map(({ key, turns, totalTokens }) => ({ key, turns, totalTokens })),
    ).toEqual([{ key: "deepseek-v4-pro", turns: 1, totalTokens: 5500 }]);
  });

  it("counts opencode's thoughts as output, apart from its non-cache input", async () => {
    const core = start(["--turn-usage-opencode"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    expect(rows(core)).toMatchObject([
      { input: 282, cache_read: 7680, cache_write: 0, output: 153, reasoning: 139 },
    ]);
    expect(core.usage.summary(range()).totals).toMatchObject({ turns: 1, totalTokens: 8115 });
  });

  it("reads grok's whole-turn usage and takes the cache out of its input", async () => {
    const core = start(["--turn-usage-grok"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    // 模型是 zulv 记的(不是 modelUsage 里带 -build 的键);输入 44635 含 44416 缓存读
    expect(rows(core)).toMatchObject([
      { model_id: "fake-fast", input: 219, cache_read: 44_416, output: 60, reasoning: 38 },
    ]);
    expect(core.usage.summary(range()).totals).toMatchObject({ turns: 1, totalTokens: 44_695 });
  });

  it("reads vibe-acp's turn usage and takes the cache read out of its cache-inclusive input", async () => {
    const core = start(["--turn-usage-vibe"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    // 输入 12000 含 10000 缓存读,要减掉;模型是 zulv 记的(vibe-acp 不随用量报模型名)
    expect(rows(core)).toMatchObject([
      {
        model_id: "fake-fast",
        input: 2000,
        cache_read: 10_000,
        cache_write: 0,
        output: 800,
        reasoning: 0,
      },
    ]);
    expect(core.usage.summary(range()).totals).toMatchObject({ turns: 1, totalTokens: 12_800 });
  });

  it("keeps fx's thought tokens and takes the cache read out of its cache-inclusive input", async () => {
    const core = start(["--turn-usage-fx"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    // fx 0.0.21 实测:一回合两次模型请求的合计,输入 15910 里 15759 是缓存读;
    // `thoughtTokens` 是输出 174 的子集,照原样记(不像 vibe-acp 恒为 0)
    expect(rows(core)).toMatchObject([
      {
        model_id: "fake-fast",
        input: 151,
        cache_read: 15_759,
        cache_write: 0,
        output: 174,
        reasoning: 99,
      },
    ]);
    expect(core.usage.summary(range()).totals).toMatchObject({ turns: 1, totalTokens: 16_084 });
  });

  it("records nothing when the agent does not report usage", async () => {
    const core = start([]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    expect(rows(core)).toEqual([]);
    expect(core.usage.summary(range()).coverage).toEqual({ first: null, last: null });
  });

  it("leaves out the credits recorded for Factory Droid earlier", () => {
    const core = start([]);
    core.db
      .prepare(
        `INSERT INTO run_credits (run_id, unit, thread_id, agent_id, provider, amount, recorded_at)
         VALUES ('r', 'credit', 't', 'droid', 'factory-droid', 3060, 10)`,
      )
      .run();

    const summary = core.usage.summary(range());
    expect(summary.credits).toMatchObject({ available: false, credits: 0 });
    expect(summary.uncounted).toEqual([]);
    expect(core.usage.summary({ ...range(), source: "credits" }).totals.turns).toBe(0);
    expect(core.usage.creditRates().rates.map((rate) => rate.provider)).toEqual(["kiro", "qoder"]);
  });

  it("lists agents that ran turns but have no token records", async () => {
    const core = start([]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);

    const uncounted = [{ agentId: "acp", credits: false }];
    expect(core.usage.summary(range()).uncounted).toEqual(uncounted);
    expect(core.usage.patterns(range()).uncounted).toEqual(uncounted);
    // 只看时间范围,不受筛选影响;点数那一类不给
    expect(core.usage.summary({ ...range(), agentIds: ["nobody"] }).uncounted).toEqual(uncounted);
    expect(core.usage.summary({ ...range(), to: 1 }).uncounted).toEqual([]);
    expect(core.usage.summary({ ...range(), source: "credits" }).uncounted).toBeUndefined();
  });

  it("keeps the records after the thread is deleted", async () => {
    const core = start(["--turn-usage"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(getThread(core.db, threadId)).toBeNull();
    expect(rows(core)).toHaveLength(1);
    expect(core.usage.summary(range()).totals.turns).toBe(1);
  });
});

describe("usage statistics (fake pi)", () => {
  const startPi = (flags: string[]) => {
    const core = startCore({
      dbPath: ":memory:",
      agents: singleAgent(fakePiAdapter(process.execPath, [FAKE_PI, ...flags])),
    });
    cores.push(core);
    return core;
  };
  const piRows = (core: Core) =>
    rows(core).map(
      ({
        run_id,
        agent_id,
        model_id,
        input,
        cache_read,
        cache_write,
        output,
        reasoning,
        cost_usd,
      }) => ({
        run_id,
        agent_id,
        model_id,
        input,
        cache_read,
        cache_write,
        output,
        reasoning,
        cost_usd,
      }),
    );

  it("records a turn from the usage on pi's assistant messages", async () => {
    const core = startPi(["--usage"]);
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, idle);

    // 不用 pi 自己估的 cost
    expect(piRows(core)).toEqual([
      {
        run_id: command.runId,
        agent_id: "pi",
        model_id: "fake/fast",
        input: 100,
        cache_read: 50,
        cache_write: 5,
        output: 20,
        reasoning: 8,
        cost_usd: null,
      },
    ]);
    expect(core.usage.summary(range()).totals).toMatchObject({
      turns: 1,
      totalTokens: 175,
      reasoning: 8,
    });
  });

  it("adds up every model request of the turn (tool calls) into one run", async () => {
    const core = startPi(["--usage"]);
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "use a tool");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, idle);

    expect(piRows(core)).toMatchObject([
      { run_id: command.runId, model_id: "fake/fast", input: 200, cache_read: 100, output: 40 },
    ]);
    expect(core.usage.summary(range()).totals).toMatchObject({ turns: 1, totalTokens: 350 });
  });

  it("records what pi spent writing the summary of a manual compaction", async () => {
    const core = startPi(["--usage"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    const runId = id("run");
    core.sink.dispatch({
      type: "thread.compact",
      commandId: id("cmd"),
      threadId,
      runId,
      itemId: id("item"),
    });
    await waitForProjection(core, threadId, (p) => p.runs.length === 2 && idle(p));
    expect(piRows(core).find((row) => row.run_id === runId)).toMatchObject({
      model_id: "fake/fast",
      input: 1000,
      output: 60,
    });
  });

  it("records nothing when pi does not report usage", async () => {
    const core = startPi([]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    expect(rows(core)).toEqual([]);
  });
});

describe("recordTurnUsage", () => {
  const tokens = { input: 1, cacheRead: 2, cacheWrite: 3, output: 4, reasoning: 1 };
  const event = {
    type: "turn.usage",
    runId: "ghost",
    byModel: false,
    parts: [{ tokens }],
  } as const;

  it("is idempotent per run and falls back to the session's agent when the run is unknown", () => {
    const core = start([]);
    recordTurnUsage(core.db, "gone", "codex", event, () => 1);
    recordTurnUsage(core.db, "gone", "codex", event, () => 2);
    expect(rows(core)).toMatchObject([
      { run_id: "ghost", agent_id: "codex", project_id: null, model_id: "", recorded_at: 1 },
    ]);
  });

  it("keeps one row per model, is idempotent per (run, model) and merges a model reported twice", () => {
    const core = start([]);
    const split = {
      type: "turn.usage",
      runId: "ghost",
      byModel: true,
      parts: [
        { model: "claude-sonnet-5", tokens },
        { model: "claude-haiku-4-5", tokens },
        { model: "claude-sonnet-5", tokens },
      ],
    } as const;
    recordTurnUsage(core.db, "gone", "claude", split, () => 1);
    recordTurnUsage(core.db, "gone", "claude", split, () => 2);
    expect(
      rows(core).map(({ model_id, input, recorded_at }) => ({ model_id, input, recorded_at })),
    ).toEqual([
      { model_id: "claude-sonnet-5", input: 2, recorded_at: 1 },
      { model_id: "claude-haiku-4-5", input: 1, recorded_at: 1 },
    ]);
  });

  it("takes the model from the agent's split, but from zulv's own record for a plain total", () => {
    const core = start([]);
    const total = {
      type: "turn.usage",
      runId: "r",
      byModel: false,
      parts: [{ tokens, model: "agent-says" }],
    } as const;
    recordTurnUsage(core.db, "gone", "codex", total, () => 1);
    // 没有 run 记录:退回 agent 自己说的
    expect(rows(core)).toMatchObject([{ model_id: "agent-says" }]);
  });

  it("never throws, so a broken statistics table cannot hurt a turn", () => {
    const core = start([]);
    core.db.exec("DROP TABLE usage_records");
    expect(() => recordTurnUsage(core.db, "t", "a", event)).not.toThrow();
  });
});

describe("ensureUsageSchema", () => {
  it("adds provider, model and project columns to the first run_credits table", () => {
    const core = start([]);
    core.db.exec(`
      DROP TABLE run_credits;
      CREATE TABLE run_credits (
        run_id TEXT NOT NULL, unit TEXT NOT NULL, thread_id TEXT NOT NULL, agent_id TEXT NOT NULL,
        unit_plural TEXT, amount REAL NOT NULL, recorded_at INTEGER NOT NULL, PRIMARY KEY (run_id, unit)
      );
      INSERT INTO run_credits VALUES ('r', 'credit', 't', 'kiro', 'credits', 0.5, 10);
    `);
    ensureUsageSchema(core.db);
    ensureUsageSchema(core.db);
    expect(core.db.prepare("SELECT * FROM run_credits").all()).toEqual([
      expect.objectContaining({ provider: "kiro", model_id: "", project_id: null, amount: 0.5 }),
    ]);
    // 老行没有模型:记成 `kiro/unknown`,按 Kiro 的官方价算
    const summary = core.usage.summary({ ...range(), from: 0, source: "credits" });
    expect(summary.byModel.map((group) => group.key)).toEqual(["kiro/unknown"]);
    expect(summary.totals.costUsd).toBeCloseTo(0.01);
  });

  it("moves the first-version table (one row per run) onto (run, model) rows", () => {
    const core = start([]);
    core.db.exec(`
      DROP TABLE usage_records;
      CREATE TABLE usage_records (
        run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, project_id TEXT, agent_id TEXT NOT NULL,
        model_id TEXT, thinking_level TEXT, run_kind TEXT NOT NULL DEFAULT 'message', origin TEXT,
        input INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL,
        output INTEGER NOT NULL, reasoning INTEGER NOT NULL, cost_usd REAL, recorded_at INTEGER NOT NULL
      );
      CREATE INDEX usage_records_time_idx ON usage_records(recorded_at);
      INSERT INTO usage_records VALUES ('a', 't', 'p', 'codex', 'gpt-6-astra', NULL, 'message', NULL, 1, 2, 3, 4, 1, NULL, 10);
      INSERT INTO usage_records VALUES ('b', 't', NULL, 'codex', NULL, NULL, 'message', NULL, 5, 6, 7, 8, 0, 0.5, 20);
    `);
    ensureUsageSchema(core.db);
    ensureUsageSchema(core.db);
    expect(
      rows(core).map(({ run_id, model_id, input, cost_usd }) => ({
        run_id,
        model_id,
        input,
        cost_usd,
      })),
    ).toEqual([
      { run_id: "a", model_id: "gpt-6-astra", input: 1, cost_usd: null },
      { run_id: "b", model_id: "", input: 5, cost_usd: 0.5 },
    ]);
    core.db
      .prepare(
        "INSERT INTO usage_records (run_id, model_id, thread_id, agent_id, input, cache_read, cache_write, output, reasoning, recorded_at) VALUES ('a', 'other', 't', 'codex', 1, 1, 1, 1, 0, 30)",
      )
      .run();
    expect(rows(core)).toHaveLength(3);
    const indexes = core.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'usage_records'")
      .all() as Array<{ name: string }>;
    expect(indexes.map((index) => index.name)).toEqual(
      expect.arrayContaining(["usage_records_time_idx", "usage_records_agent_time_idx"]),
    );
  });
});

describe("turn credits (fake ACP agent, Kiro shape)", () => {
  it("records each turn's credits and totals them for the thread", async () => {
    const core = start(["--kiro-credits"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    core.sink.dispatch(messageCommand(threadId, "again"));
    await waitForProjection(core, threadId, (p) => idle(p) && p.runs.length === 2);

    const { credits } = core.usage.thread(threadId);
    // 每回合 0.1;replay 的旧回合(5)和会话累计都不算
    expect(Object.keys(credits.byRun)).toHaveLength(2);
    for (const list of Object.values(credits.byRun))
      expect(list).toEqual([{ amount: 0.1, unit: "credit", unitPlural: "credits" }]);
    expect(credits.total).toHaveLength(1);
    expect(credits.total[0]).toMatchObject({ unit: "credit", unitPlural: "credits" });
    expect(credits.total[0]!.amount).toBeCloseTo(0.2);

    // 用量页的点数那一类:点数在 `input` 里,模型是 `<provider>/<模型>`;这个 provider 没有官方价,先是未定价
    const creditRange = { ...range(), source: "credits" as const };
    expect(core.usage.summary(range()).uncounted).toEqual([{ agentId: "acp", credits: true }]);
    const before = core.usage.summary(creditRange);
    expect(before.totals.turns).toBe(2);
    expect(before.totals.input).toBeCloseTo(0.2);
    expect(before.totals.costUsd).toBe(0);
    expect(before.byModel.map((group) => group.key)).toEqual(["acp/fake-fast"]);
    expect(before.filters.models).toEqual(["acp/fake-fast"]);
    expect(before).not.toHaveProperty("credits");
    expect(core.usage.summary(range()).credits).toMatchObject({
      available: true,
      turns: 2,
      costUsd: 0,
    });

    // 设了每点价格:金额按估算算,主页面的折算跟着变;恢复官方价(这里没有)又回到未定价
    expect(core.usage.setCreditRate("acp", 0.02).rates).toContainEqual({
      provider: "acp",
      usd: 0.02,
      defaultUsd: null,
      custom: true,
    });
    const priced = core.usage.summary(creditRange);
    expect(priced.totals.costUsd).toBeCloseTo(0.004);
    expect(priced.totals.estimatedCostUsd).toBeCloseTo(0.004);
    expect(core.usage.summary(range()).credits!.costUsd).toBeCloseTo(0.004);
    expect(core.usage.patterns(creditRange).totals.costUsd).toBeCloseTo(0.004);
    // 只看别的模型(token 那边的):点数那部分不算
    expect(core.usage.summary({ ...range(), modelIds: ["fake-fast"] }).credits!.turns).toBe(0);
    core.usage.setCreditRate("acp", null);
    expect(core.usage.summary(creditRange).totals.costUsd).toBe(0);
    expect(() => core.usage.setCreditRate("acp", -1)).toThrow();
    // Kiro 带官方价
    expect(core.usage.creditRates().rates).toContainEqual({
      provider: "kiro",
      usd: 0.02,
      defaultUsd: 0.02,
      custom: false,
    });
  });
});

describe("thread stats (fake ACP agent)", () => {
  it("measures turns, adds the reported cost and token usage, and inspects the context", async () => {
    const core = start(["--turn-usage", "--usage", "--context-markdown"]);
    const { threadId } = createThread(core);
    core.sink.dispatch({
      type: "thread.setRuntimeMode",
      commandId: id("cmd"),
      threadId,
      runtimeMode: "full-access",
    });
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    core.sink.dispatch(messageCommand(threadId, "write a file"));
    await waitForProjection(core, threadId, (p) => idle(p) && p.runs.length === 2);

    const stats = core.usage.thread(threadId);
    expect(stats.activity).toMatchObject({
      turns: 2,
      agentTurns: 0,
      compactions: 0,
      finishedTurns: 2,
      measuredTurns: 2,
      toolCalls: 1,
    });
    expect(stats.activity.avgFirstOutputMs).not.toBeNull();
    expect(stats.activity.durationMs).toBeGreaterThan(0);
    expect(
      stats.activity.modelMs + stats.activity.toolMs + stats.activity.waitMs,
    ).toBeLessThanOrEqual(stats.activity.durationMs);
    expect(stats.tokens).toMatchObject({ input: 1206, cacheRead: 144_896, turnsCounted: 2 });
    // the fake agent reports a session cost (used / 1M): it wins over the (unpriced) estimate
    expect(stats.cost.source).toBe("reported");
    expect(stats.cost.reportedUsd).toBeGreaterThan(0);
    expect(stats.cost.unpricedTokens).toBe(0);

    expect(core.contextInspector.snapshot(threadId)).toMatchObject({
      supported: true,
      data: null,
      stale: true,
    });
    const breakdown = await core.contextInspector.inspect(threadId);
    expect(breakdown?.categories.map((category) => category.key)).toEqual([
      "systemPrompt",
      "systemTools",
      "messages",
    ]);
    expect(breakdown).toMatchObject({ size: 200_000, reserved: 33_000, agentId: "acp" });
    expect(core.contextInspector.snapshot(threadId)).toMatchObject({ stale: false });

    // 存在库里:换一个没有会话的检查器(相当于服务端重启后)照样拿得到,只是探不了
    const restarted = createContextInspector({
      db: core.db,
      session: () => undefined,
      agentOf: () => "acp",
    });
    expect(restarted.snapshot(threadId)).toMatchObject({
      supported: false,
      data: { measuredAt: breakdown!.measuredAt, agentId: "acp" },
      stale: false,
    });
    await expect(restarted.inspect(threadId)).resolves.toMatchObject({ used: breakdown!.used });
    // 换了 agent 不给旧的
    expect(
      createContextInspector({
        db: core.db,
        session: () => undefined,
        agentOf: () => "other",
      }).snapshot(threadId).data,
    ).toBeNull();
    // the probe is not a turn and left nothing in the timeline
    const items = core.db
      .prepare(
        "SELECT COUNT(*) AS n FROM projection_turn_items WHERE payload_json LIKE '%Context Usage%'",
      )
      .get() as { n: number };
    expect(items.n).toBe(0);

    // 随线程删除
    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    const left = core.db
      .prepare("SELECT COUNT(*) AS n FROM context_breakdowns WHERE thread_id = ?")
      .get(threadId) as { n: number };
    expect(left.n).toBe(0);
  });
});

describe("turn credits (fake ACP agent, Qoder shape)", () => {
  it("turns the session total into per-turn credits", async () => {
    const core = start(["--qoder-credits"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, idle);
    core.sink.dispatch(messageCommand(threadId, "again"));
    await waitForProjection(core, threadId, (p) => idle(p) && p.runs.length === 2);

    // 会话累计 0.25 → 0.5:新开的会话从 0 算起,每回合 0.25;全 0 的 token 不记
    const { credits } = core.usage.thread(threadId);
    expect(Object.keys(credits.byRun)).toHaveLength(2);
    for (const list of Object.values(credits.byRun))
      expect(list).toEqual([{ amount: 0.25, unit: "credit", unitPlural: "credits" }]);
    expect(rows(core)).toEqual([]);
  });
});

describe("recordSessionCredits", () => {
  const setup = () => {
    const core = startCore({ dbPath: ":memory:", agents: singleAgent(fakeAgentAdapter()) });
    cores.push(core);
    const { threadId } = createThread(core);
    const record = (runId: string, total: number, session: { id: string; fresh: boolean }) =>
      core.usage.credits(
        threadId,
        "fake",
        "qoder",
        {
          type: "turn.credits",
          runId,
          sessionTotal: true,
          credits: [{ amount: total, unit: "credit", unitPlural: "credits" }],
        },
        session,
      );
    const amounts = () =>
      Object.fromEntries(
        (
          core.db.prepare("SELECT run_id, amount FROM run_credits").all() as Array<{
            run_id: string;
            amount: number;
          }>
        ).map((row) => [row.run_id, row.amount]),
      );
    return { core, record, amounts };
  };

  it("starts fresh sessions from zero and differences later totals", () => {
    const { record, amounts } = setup();
    record("r1", 0.29, { id: "s", fresh: true });
    record("r2", 0.31, { id: "s", fresh: true });
    // 同一回合报两次(插话的 prompt)也只算涨的那部分
    record("r2", 0.35, { id: "s", fresh: true });
    const result = amounts();
    expect(result["r1"]).toBeCloseTo(0.29);
    expect(result["r2"]).toBeCloseTo(0.06);
  });

  it("only takes a baseline from a resumed session it has not seen, then keeps counting", () => {
    const { record, amounts } = setup();
    record("r1", 3, { id: "old", fresh: false });
    expect(amounts()).toEqual({});
    record("r2", 3.5, { id: "old", fresh: false });
    expect(amounts()["r2"]).toBeCloseTo(0.5);
  });

  it("ignores a late, smaller total without moving the baseline back", () => {
    const { record, amounts } = setup();
    record("r1", 1, { id: "s", fresh: true });
    record("r1", 0.8, { id: "s", fresh: true });
    record("r2", 1.2, { id: "s", fresh: true });
    const result = amounts();
    expect(result["r1"]).toBeCloseTo(1);
    expect(result["r2"]).toBeCloseTo(0.2);
  });

  it("skips session totals without a session and has Qoder's default price", () => {
    const { core, amounts } = setup();
    core.usage.credits("t", "fake", "qoder", {
      type: "turn.credits",
      runId: "r",
      sessionTotal: true,
      credits: [{ amount: 1, unit: "credit" }],
    });
    expect(amounts()).toEqual({});
    expect(core.usage.creditRates().rates).toContainEqual({
      provider: "qoder",
      usd: 0.01,
      defaultUsd: 0.01,
      custom: false,
    });
  });
});

describe("creditProviderOf", () => {
  it("files Qoder instances under qoder or qoder-cn and others under their base", () => {
    expect(
      creditProviderOf({ id: "qoder", base: "qoder", command: ["npx", "@qoder-ai/qodercli"] }),
    ).toBe("qoder");
    expect(
      creditProviderOf({ id: "mine", base: "mine", command: ["/usr/local/bin/qodercli", "--acp"] }),
    ).toBe("qoder");
    expect(creditProviderOf({ id: "cn", base: "cn", command: ["qoderclicn", "--acp"] })).toBe(
      "qoder-cn",
    );
    expect(creditProviderOf({ id: "kiro-2", base: "kiro", command: ["kiro-cli", "acp"] })).toBe(
      "kiro",
    );
  });
});
