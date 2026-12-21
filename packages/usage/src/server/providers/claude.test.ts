import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createClaudeQuotaProbe, parseClaudeQuota } from "./claude.ts";

const NOW = 1_800_000_000_000;

/** claude-agent-acp 0.118 `quota/status` 的形状(`quota-status.ts` 的 `snapshot()`)。 */
const POOLS = [
  {
    poolId: "plan",
    label: "Plan usage",
    url: "https://claude.ai/settings/usage",
    state: "available",
    meters: [
      {
        meterId: "five_hour",
        label: "5-hour limit",
        usedPercent: 42.5,
        window: "PT5H",
        resetsAt: "2027-01-15T10:00:00.000Z",
      },
      {
        meterId: "seven_day",
        label: "Weekly limit",
        usedPercent: 17,
        window: "P7D",
        resetsAt: "2027-01-20T00:00:00.000Z",
        status: "ok",
      },
    ],
  },
  {
    poolId: "seven_day_opus",
    label: "Opus weekly",
    state: "exhausted",
    meters: [{ meterId: "seven_day", label: "Weekly limit", window: "P7D", status: "exceeded" }],
  },
  {
    poolId: "extra_usage",
    label: "Extra usage",
    state: "available",
    meters: [
      {
        meterId: "monthly_cap",
        label: "Monthly spend limit",
        usedPercent: 12.4,
        used: 12.4,
        limit: 100,
        unit: "USD",
      },
    ],
  },
];

const SUBSCRIPTION = {
  state: "authenticated",
  accounts: [
    {
      label: "Claude Max",
      active: true,
      email: "me@example.com",
      _meta: { claudeCode: { kind: "account", plan: "max" } },
    },
  ],
};

describe("parseClaudeQuota", () => {
  it("maps the plan, per-model and extra usage pools", () => {
    const quota = parseClaudeQuota(
      "claude",
      "claude",
      { supported: true, pools: POOLS, auth: SUBSCRIPTION },
      NOW,
    );
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "subscription",
      planType: "Claude Max",
      email: "me@example.com",
      primary: {
        id: "claudeFiveHour",
        usedPercent: 42.5,
        windowDurationMins: 300,
        resetsAt: Date.parse("2027-01-15T10:00:00.000Z") / 1000,
      },
      secondary: { id: "claudeWeekly", usedPercent: 17, windowDurationMins: 10080 },
      extra: [
        { id: "claudeModelWeekly", label: "Opus", usedPercent: 100, limited: true },
        { id: "claudeExtraUsage", usedPercent: 12.4, used: 12.4, limit: 100, unit: "usd" },
      ],
      workspace: { name: null, url: "https://claude.ai/settings/usage" },
    });
  });

  it("keeps only the percentage of extra usage in another currency, and skips unavailable pools", () => {
    const quota = parseClaudeQuota(
      "claude",
      "claude",
      {
        supported: true,
        pools: [
          POOLS[0],
          {
            poolId: "extra_usage",
            state: "available",
            meters: [{ meterId: "monthly_cap", usedPercent: 5, used: 5, limit: 100, unit: "EUR" }],
          },
          {
            poolId: "extra_usage",
            state: "unavailable",
            description: "Extra usage is not set up",
            meters: [],
          },
        ],
        auth: SUBSCRIPTION,
      },
      NOW,
    );
    expect(quota.extra).toEqual([
      { id: "claudeExtraUsage", usedPercent: 5, windowDurationMins: null, resetsAt: null },
    ]);
  });

  it("says why there is nothing to show", () => {
    const old = parseClaudeQuota(
      "claude",
      "claude",
      { supported: false, pools: [], auth: null },
      NOW,
    );
    expect(old).toMatchObject({ status: "unsupported" });
    expect(old.message).toMatch(/0\.118/);

    const apiKey = parseClaudeQuota(
      "claude",
      "claude",
      {
        supported: true,
        pools: [],
        auth: {
          state: "authenticated",
          accounts: [
            {
              label: "Anthropic API key",
              active: true,
              _meta: { claudeCode: { kind: "api_key" } },
            },
          ],
        },
      },
      NOW,
    );
    expect(apiKey).toMatchObject({ status: "unsupported", accountType: "apiKey" });
    expect(apiKey.planType).toBeUndefined();

    const signedOut = parseClaudeQuota(
      "claude",
      "claude",
      { supported: true, pools: [], auth: { state: "unauthenticated" } },
      NOW,
    );
    expect(signedOut.status).toBe("unauthenticated");
  });
});

describe("createClaudeQuotaProbe", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** 假的 claude-agent-acp:把 `session/new` 的参数和收到的方法记到 `log`。 */
  function fakeAdapter(options: { quota: boolean; sessionError?: unknown }) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-claude-quota-"));
    dirs.push(dir);
    const bin = path.join(dir, "claude-agent-acp");
    const log = path.join(dir, "log.json");
    writeFileSync(
      bin,
      [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        `const log = ${JSON.stringify(log)};`,
        `const quota = ${JSON.stringify(options.quota)};`,
        `const sessionError = ${JSON.stringify(options.sessionError ?? null)};`,
        `const pools = ${JSON.stringify(POOLS)};`,
        `const auth = ${JSON.stringify(SUBSCRIPTION)};`,
        "const seen = [];",
        'const reply = (message) => process.stdout.write(JSON.stringify(message) + "\\n");',
        'require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {',
        "  const request = JSON.parse(line);",
        "  seen.push({ method: request.method, params: request.params });",
        "  fs.writeFileSync(log, JSON.stringify(seen));",
        "  const ok = (result) => reply({ jsonrpc: '2.0', id: request.id, result });",
        '  if (request.method === "initialize")',
        "    ok({ protocolVersion: 1, agentCapabilities: { auth: { status: {} }, ...(quota ? { quota: {} } : {}) } });",
        '  else if (request.method === "session/new") {',
        "    if (sessionError) return reply({ jsonrpc: '2.0', id: request.id, error: sessionError });",
        '    reply({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "available_commands_update", availableCommands: [] } } });',
        '    ok({ sessionId: "s1" });',
        '  } else if (request.method === "quota/status") ok({ pools });',
        '  else if (request.method === "auth/status") ok(auth);',
        '  else if (request.method === "session/close") ok({});',
        "});",
      ].join("\n"),
    );
    chmodSync(bin, 0o755);
    return {
      bin,
      seen: () => JSON.parse(readFileSync(log, "utf8")) as Array<{ method: string; params: any }>,
    };
  }

  it("opens an isolated session, reads quota/status and closes the session", async () => {
    const fake = fakeAdapter({ quota: true });
    const quota = await createClaudeQuotaProbe({ timeoutMs: 10_000 }).probe({
      agentId: "claude",
      provider: "claude",
      command: [fake.bin],
    });
    expect(quota).toMatchObject({
      status: "ok",
      planType: "Claude Max",
      primary: { usedPercent: 42.5 },
    });
    const seen = fake.seen();
    expect(seen.map((entry) => entry.method)).toEqual([
      "initialize",
      "session/new",
      "quota/status",
      "auth/status",
      "session/close",
    ]);
    // 不读用户的设置:不跑 hook、不起用户的 MCP、不留会话记录
    expect(seen[1]!.params._meta).toEqual({
      claudeCode: { options: { settingSources: [], strictMcpConfig: true, persistSession: false } },
    });
  });

  it("does not open a session on an adapter without quota/status", async () => {
    const fake = fakeAdapter({ quota: false });
    const quota = await createClaudeQuotaProbe({ timeoutMs: 10_000 }).probe({
      agentId: "claude",
      provider: "claude",
      command: [fake.bin],
    });
    expect(quota.status).toBe("unsupported");
    expect(fake.seen().map((entry) => entry.method)).toEqual(["initialize", "auth/status"]);
  });

  it("reports a refused session as signed out", async () => {
    const fake = fakeAdapter({
      quota: true,
      sessionError: { code: -32000, message: "Authentication required" },
    });
    const quota = await createClaudeQuotaProbe({ timeoutMs: 10_000 }).probe({
      agentId: "claude",
      provider: "claude",
      command: [fake.bin],
    });
    expect(quota).toMatchObject({ status: "unauthenticated", message: "Authentication required" });
  });
});
