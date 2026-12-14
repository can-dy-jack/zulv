import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  consoleUrlOf,
  createMinimaxQuotaProbe,
  isMinimaxTarget,
  minimaxCredentials,
  minimaxDataDir,
  parseMinimaxQuota,
  parseRemainsPercent,
  parseTokenPlanRemains,
} from "./minimax.ts";

const target = (
  provider: string,
  command: ReadonlyArray<string>,
  env?: Record<string, string>,
) => ({
  agentId: provider,
  provider,
  command,
  ...(env === undefined ? {} : { env }),
});

/** 临时 HOME,可以放一份 `.minimax/`(config.yaml 和 auth 目录)。 */
function homeWith(dataDirName: string | null, files: ReadonlyArray<[string, string]>): string {
  const home = mkdtempSync(join(tmpdir(), "zulv-minimax-quota-"));
  if (dataDirName !== null) {
    for (const [relative, content] of files) {
      const file = join(home, dataDirName, relative);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
  }
  return home;
}

const CONFIG_WITH_KEY = `
default_model = "MiniMax-M2.7"
region = "cn"
api_key: "sk-config-key"
`;

const AUTH_JSON_CN = JSON.stringify({
  accessToken: "oauth-access-token",
  refreshToken: "oauth-refresh-token",
  tokenType: "Bearer",
  expiresAtMs: 1_900_000_000_000,
});

/** 实测的 `remains_percent` 响应(5 小时 8% / 每周 19%,带毫秒重置时间)。 */
const REMAINS_PERCENT = {
  model_remains: [
    {
      model_name: "general",
      current_interval_used_percent: "8%",
      current_interval_total_percent: "100%",
      current_interval_status: 1,
      end_time: 1_796_731_215_319,
      remains_time: 1_553_506,
      current_weekly_used_percent: "19%",
      current_weekly_total_percent: "100%",
      current_weekly_status: 1,
      weekly_end_time: 1_797_274_352_477,
      weekly_remains_time: 544_690_664,
    },
  ],
  base_resp: { status_code: 0, status_msg: "success" },
};

const REMAINS_PERCENT_EXHAUSTED = {
  model_remains: [
    {
      model_name: "general",
      current_interval_used_percent: "100%",
      current_interval_status: 2,
      end_time: 1_796_731_215_319,
      current_weekly_used_percent: "55%",
      current_weekly_status: 1,
      weekly_end_time: 1_797_274_352_477,
    },
  ],
  base_resp: { status_code: 0, status_msg: "success" },
};

/** `/v1/token_plan/remains` 响应;`usage_count` 实际是剩余额度。 */
const TOKEN_PLAN_REMAINS = {
  code: 0,
  data: {
    current_interval_total_count: 5_000_000,
    current_interval_usage_count: 1_245_300,
    current_interval_reset_time: "2026-06-19T21:00:00+08:00",
    current_weekly_total_count: 35_000_000,
    current_weekly_usage_count: 8_420_000,
    current_weekly_reset_time: "2026-06-23T00:00:00+08:00",
  },
};

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 记录请求、按 URL 分发响应的假 fetch。 */
function fakeFetch(routes: ReadonlyArray<[string, Response]>): typeof fetch {
  const calls: Array<{ url: string; authorization: string | null }> = [];
  const impl = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
    const url = String(input);
    const authorization = init?.headers?.["authorization"] ?? null;
    calls.push({ url, authorization });
    for (const [needle, response] of routes) {
      if (url.includes(needle)) return response.clone();
    }
    return jsonResponse(404, { base_resp: { status_code: 404, status_msg: "not found" } });
  }) as typeof fetch;
  return Object.assign(impl, { calls });
}

describe("isMinimaxTarget", () => {
  it("matches registry ids, the mcode bin and npx launchers, and nothing else", () => {
    expect(
      isMinimaxTarget(target("minimax-code", ["npx", "@minimax-ai/code-acp@0.8.5", "acp"])),
    ).toBe(true);
    expect(isMinimaxTarget(target("my-minimax", ["whatever"]))).toBe(true);
    expect(isMinimaxTarget(target("x", ["mcode", "acp"]))).toBe(true);
    expect(isMinimaxTarget(target("x", ["/usr/local/bin/mcode"]))).toBe(true);
    expect(isMinimaxTarget(target("x", ["npx", "-y", "@minimax-ai/code-acp@0.8.5", "acp"]))).toBe(
      true,
    );
    expect(
      isMinimaxTarget(
        target("x", ["node", "/opt/zulv/tools/registry-minimax-code/0.8.5/bin/mcode-acp.js"]),
      ),
    ).toBe(true);
    expect(isMinimaxTarget(target("codex", ["codex-acp"]))).toBe(false);
    expect(isMinimaxTarget(target("x", ["npx", "-y", "@acme/minimax-tools"]))).toBe(false);
    expect(isMinimaxTarget(target("x", ["npx", "-y", "minimaxizer"]))).toBe(false);
  });
});

describe("minimaxCredentials", () => {
  it("prefers env keys, then config.yaml, and derives bases from region", () => {
    const home = homeWith(null, []);
    const fromEnv = minimaxCredentials({ MINIMAX_API_KEY: "sk-env" }, home);
    expect(fromEnv.apiKey).toBe("sk-env");
    expect(fromEnv.oauth).toBe(null);
    expect(fromEnv.bases).toEqual(["https://api.minimax.io", "https://api.minimaxi.com"]);

    const withConfig = homeWith(".minimax", [["config.yaml", CONFIG_WITH_KEY]]);
    const fromConfig = minimaxCredentials({}, withConfig);
    expect(fromConfig.apiKey).toBe("sk-config-key");
    // config 里 region = "cn",国内节点排前面
    expect(fromConfig.bases[0]).toBe("https://api.minimaxi.com");

    // MCODE_PROVIDER_API_KEY 优先于 MINIMAX_API_KEY
    const both = minimaxCredentials(
      { MCODE_PROVIDER_API_KEY: "sk-mcode", MINIMAX_API_KEY: "sk-minimax" },
      home,
    );
    expect(both.apiKey).toBe("sk-mcode");

    // MINIMAX_API_BASE 一票锁定 base
    const locked = minimaxCredentials({ MINIMAX_API_BASE: "https://proxy.example.com/" }, home);
    expect(locked.bases).toEqual(["https://proxy.example.com"]);
  });

  it("reads the OAuth token from auth/<env>/<region>/mcode-public/auth.json", () => {
    const home = homeWith(".minimax", [["auth/prod/cn/mcode-public/auth.json", AUTH_JSON_CN]]);
    const creds = minimaxCredentials({}, home);
    expect(creds.apiKey).toBe(null);
    expect(creds.oauth).toEqual({ token: "oauth-access-token", region: "cn" });
    expect(creds.bases[0]).toBe("https://api.minimaxi.com");
  });

  it("honours MINIMAX_DATA_DIR for the data directory", () => {
    const home = homeWith("custom-data", [["config.yaml", CONFIG_WITH_KEY]]);
    expect(minimaxDataDir({ MINIMAX_DATA_DIR: "~/custom-data" }, home)).toBe(
      join(home, "custom-data"),
    );
    expect(minimaxDataDir({}, home)).toBe(join(home, ".minimax"));
  });
});

describe("parseRemainsPercent", () => {
  it("maps model_remains to the 5-hour and weekly windows", () => {
    const windows = parseRemainsPercent(REMAINS_PERCENT);
    expect(windows).toHaveLength(2);
    expect(windows?.[0]).toMatchObject({
      id: "minimaxFiveHour",
      usedPercent: 8,
      windowDurationMins: 300,
      resetsAt: 1_796_731_215,
    });
    expect(windows?.[1]).toMatchObject({
      id: "minimaxWeekly",
      usedPercent: 19,
      windowDurationMins: 10_080,
      resetsAt: 1_797_274_352,
    });
  });

  it("marks exhausted windows as limited", () => {
    const windows = parseRemainsPercent(REMAINS_PERCENT_EXHAUSTED);
    expect(windows?.[0]?.limited).toBe(true);
    expect(windows?.[1]?.limited).toBeUndefined();
  });

  it("returns null for pay-as-you-go accounts without plan windows", () => {
    expect(parseRemainsPercent({ model_remains: [], base_resp: { status_code: 0 } })).toBe(null);
    expect(parseRemainsPercent({ base_resp: { status_code: 0 } })).toBe(null);
    expect(parseRemainsPercent("nope")).toBe(null);
  });
});

describe("parseTokenPlanRemains", () => {
  it("computes used percent from the mislabeled remaining counts", () => {
    const windows = parseTokenPlanRemains(TOKEN_PLAN_REMAINS);
    expect(windows).toHaveLength(2);
    // usage_count 实际是剩余:已用 = (1 - 1245300/5000000) * 100 ≈ 75.094
    expect(windows?.[0]?.usedPercent).toBeCloseTo(75.094, 2);
    expect(windows?.[0]?.id).toBe("minimaxFiveHour");
    expect(windows?.[0]?.resetsAt).toBe(Math.floor(Date.parse("2026-06-19T21:00:00+08:00") / 1000));
    expect(windows?.[1]?.usedPercent).toBeCloseTo((1 - 8_420_000 / 35_000_000) * 100, 2);
    expect(windows?.[1]?.id).toBe("minimaxWeekly");
  });

  it("returns null when nothing usable is in the body", () => {
    expect(parseTokenPlanRemains({ code: 0, data: {} })).toBe(null);
    expect(parseTokenPlanRemains(null)).toBe(null);
  });
});

describe("consoleUrlOf", () => {
  it("picks the console url by region host", () => {
    expect(consoleUrlOf("https://api.minimax.io")).toBe(
      "https://platform.minimax.io/console/usage",
    );
    expect(consoleUrlOf("https://api.minimaxi.com")).toBe(
      "https://platform.minimaxi.com/console/usage",
    );
  });
});

describe("parseMinimaxQuota", () => {
  it("builds a subscription snapshot with primary/secondary windows", () => {
    const windows = parseRemainsPercent(REMAINS_PERCENT);
    const snapshot = parseMinimaxQuota(
      "minimax-code",
      "minimax-code",
      {
        windows,
        source: "remainsPercent",
        base: "https://api.minimax.io",
      },
      1_800_000_000_000,
    );
    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("subscription");
    expect(snapshot.planType).toBe("Token Plan");
    expect(snapshot.primary?.id).toBe("minimaxFiveHour");
    expect(snapshot.secondary?.id).toBe("minimaxWeekly");
    expect(snapshot.workspace?.url).toBe("https://platform.minimax.io/console/usage");
  });

  it("reports unsupported for accounts without plan windows", () => {
    const snapshot = parseMinimaxQuota(
      "minimax-code",
      "minimax-code",
      {
        windows: null,
        source: "remainsPercent",
        base: "https://api.minimaxi.com",
      },
      1_800_000_000_000,
    );
    expect(snapshot.status).toBe("unsupported");
    expect(snapshot.workspace?.url).toBe("https://platform.minimaxi.com/console/usage");
  });
});

describe("createMinimaxQuotaProbe", () => {
  it("queries remains_percent with the env API key on the global base first", async () => {
    const fetchImpl = fakeFetch([
      [
        "api.minimax.io/backend/account/token_plan/remains_percent",
        jsonResponse(200, REMAINS_PERCENT),
      ],
    ]);
    const probe = createMinimaxQuotaProbe({ fetchImpl, home: homeWith(null, []) });
    const snapshot = await probe.probe(
      target("minimax-code", ["npx", "@minimax-ai/code-acp@0.8.5", "acp"], {
        MINIMAX_API_KEY: "sk-env",
      }),
    );
    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("subscription");
    expect(snapshot.primary?.id).toBe("minimaxFiveHour");
    expect(snapshot.primary?.usedPercent).toBe(8);
    expect(snapshot.secondary?.id).toBe("minimaxWeekly");
    const calls = (
      fetchImpl as unknown as { calls: Array<{ url: string; authorization: string | null }> }
    ).calls;
    expect(calls[0]?.url).toBe("https://api.minimax.io/backend/account/token_plan/remains_percent");
    expect(calls[0]?.authorization).toBe("Bearer sk-env");
  });

  it("falls back to /v1/token_plan/remains when remains_percent is not found", async () => {
    const fetchImpl = fakeFetch([
      ["api.minimax.io/backend/account/token_plan/remains_percent", jsonResponse(404, {})],
      ["api.minimax.io/v1/token_plan/remains", jsonResponse(200, TOKEN_PLAN_REMAINS)],
    ]);
    const probe = createMinimaxQuotaProbe({ fetchImpl, home: homeWith(null, []) });
    const snapshot = await probe.probe(
      target("minimax-code", ["mcode", "acp"], { MCODE_PROVIDER_API_KEY: "sk-mcode" }),
    );
    expect(snapshot.status).toBe("ok");
    expect(snapshot.planType).toBe("Token Plan");
    expect(snapshot.primary?.id).toBe("minimaxFiveHour");
    expect(snapshot.primary?.usedPercent).toBeCloseTo(75.094, 2);
  });

  it("reports unsupported when the key has no plan windows", async () => {
    const fetchImpl = fakeFetch([
      ["remains_percent", jsonResponse(200, { model_remains: [], base_resp: { status_code: 0 } })],
    ]);
    const probe = createMinimaxQuotaProbe({ fetchImpl, home: homeWith(null, []) });
    const snapshot = await probe.probe(
      target("minimax-code", ["mcode", "acp"], { MINIMAX_API_KEY: "sk-payg" }),
    );
    expect(snapshot.status).toBe("unsupported");
  });

  it("reports unauthenticated when the key is rejected", async () => {
    const fetchImpl = fakeFetch([
      ["remains_percent", jsonResponse(401, { base_resp: { status_code: 401 } })],
    ]);
    const probe = createMinimaxQuotaProbe({ fetchImpl, home: homeWith(null, []) });
    const snapshot = await probe.probe(
      target("minimax-code", ["mcode", "acp"], { MINIMAX_API_KEY: "sk-bad" }),
    );
    expect(snapshot.status).toBe("unauthenticated");
  });

  it("uses the OAuth token from auth.json against the CN coding_plan endpoint", async () => {
    const home = homeWith(".minimax", [["auth/prod/cn/mcode-public/auth.json", AUTH_JSON_CN]]);
    const fetchImpl = fakeFetch([
      [
        "api.minimaxi.com/v1/api/openplatform/coding_plan/remains",
        jsonResponse(200, REMAINS_PERCENT),
      ],
    ]);
    const probe = createMinimaxQuotaProbe({ fetchImpl, home });
    const snapshot = await probe.probe(target("minimax-code", ["mcode", "acp"]));
    expect(snapshot.status).toBe("ok");
    expect(snapshot.planType).toBe("MiniMax Coding Plan");
    expect(snapshot.workspace?.url).toBe("https://platform.minimaxi.com/console/usage");
    const calls = (
      fetchImpl as unknown as { calls: Array<{ url: string; authorization: string | null }> }
    ).calls;
    expect(calls[0]?.url).toBe("https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains");
    expect(calls[0]?.authorization).toBe("Bearer oauth-access-token");
  });

  it("reports unauthenticated when no credentials exist", async () => {
    const fetchImpl = fakeFetch([]);
    const probe = createMinimaxQuotaProbe({ fetchImpl, home: homeWith(null, []) });
    const snapshot = await probe.probe(target("minimax-code", ["mcode", "acp"]));
    expect(snapshot.status).toBe("unauthenticated");
    expect(snapshot.message).toContain("mcode login");
  });

  it("tries the other region when the first base fails, and reports the error", async () => {
    const fetchImpl = fakeFetch([
      ["api.minimax.io", jsonResponse(500, {})],
      ["api.minimaxi.com", jsonResponse(500, {})],
    ]);
    const probe = createMinimaxQuotaProbe({ fetchImpl, home: homeWith(null, []) });
    const snapshot = await probe.probe(
      target("minimax-code", ["mcode", "acp"], { MINIMAX_API_KEY: "sk-env" }),
    );
    expect(snapshot.status).toBe("error");
    const calls = (fetchImpl as unknown as { calls: Array<{ url: string }> }).calls;
    expect(calls.map((call) => call.url)).toContain(
      "https://api.minimax.io/backend/account/token_plan/remains_percent",
    );
    expect(calls.some((call) => call.url.startsWith("https://api.minimaxi.com/"))).toBe(true);
  });
});
