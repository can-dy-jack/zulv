import { describe, expect, it } from "vite-plus/test";
import {
  bizCodeOf,
  createGlmQuotaProbe,
  glmBalanceOf,
  glmCredentials,
  glmLevelOf,
  glmQuotaProbe,
  glmWindowsOf,
  isGlmTarget,
  parseGlmQuota,
} from "./glm.ts";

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

/** 实测形态的 quota/limit 响应:5 小时 / 每周 TOKENS_LIMIT + 月度 MCP 次数 TIME_LIMIT。 */
const quota = {
  code: 200,
  success: true,
  data: {
    level: "pro",
    limits: [
      {
        type: "TOKENS_LIMIT",
        unit: 3,
        number: 5,
        usage: 10000,
        percentage: 62,
        nextResetTime: 1_795_693_919_172,
      },
      {
        type: "TOKENS_LIMIT",
        unit: 6,
        number: 1,
        percentage: 24,
        nextResetTime: 1_796_138_941_984,
      },
      {
        type: "TOKENS_LIMIT",
        unit: 7,
        number: 1,
        percentage: 5,
        nextResetTime: 1_798_000_000_000,
      },
      {
        type: "TIME_LIMIT",
        unit: 5,
        number: 1,
        usage: 4000,
        percentage: 0,
        nextResetTime: 1_797_002_941_999,
      },
    ],
  },
};

const accountReport = {
  code: 200,
  success: true,
  data: {
    balance: 12.5,
    availableBalance: 12.5,
    rechargeAmount: 20,
    giveAmount: 0,
    frozenBalance: 0,
  },
};

describe("isGlmTarget", () => {
  it("matches the registry id, the glm bin and npx launchers, and nothing else", () => {
    expect(isGlmTarget(target("glm-acp-agent", ["glm-acp-agent", "acp"]))).toBe(true);
    expect(isGlmTarget(target("glm", ["glm-acp-agent"]))).toBe(true);
    expect(isGlmTarget(target("x", ["/usr/local/bin/glm-acp-agent"]))).toBe(true);
    expect(isGlmTarget(target("x", ["npx", "-y", "glm-acp-agent@1.16.0", "acp"]))).toBe(true);
    expect(isGlmTarget(target("x", ["npx", "@zai-org/glm-acp-agent"]))).toBe(true);
    expect(isGlmTarget(target("x", ["node", "/opt/glm-acp-agent/dist/main.mjs"]))).toBe(true);
    expect(isGlmTarget(target("x", ["node", "/opt/glm-acp-agentx/dist/main.mjs"]))).toBe(false);
    expect(isGlmTarget(target("codex", ["codex-acp"]))).toBe(false);
    expect(isGlmTarget(target("x", ["npx", "-y", "@acme/other"]))).toBe(false);
  });
});

describe("glmCredentials", () => {
  it("picks the international site for Z_AI_API_KEY and the domestic site for ZHIPU_API_KEY / ZAI_API_KEY", () => {
    expect(glmCredentials({ Z_AI_API_KEY: "sk-global" })).toMatchObject({
      origin: "https://api.z.ai",
      key: "sk-global",
    });
    expect(glmCredentials({ ZHIPU_API_KEY: "sk-cn" })?.origin).toBe("https://open.bigmodel.cn");
    expect(glmCredentials({ ZAI_API_KEY: "sk-cn2" })?.origin).toBe("https://open.bigmodel.cn");
    expect(glmCredentials({})).toBe(null);
    expect(glmCredentials({ Z_AI_API_KEY: "  " })).toBe(null);
  });

  it("honours ACP_GLM_BASE_URL when it is an allowed https origin, and ignores it otherwise", () => {
    expect(
      glmCredentials({ ACP_GLM_BASE_URL: "https://dev.bigmodel.cn/", ZHIPU_API_KEY: "sk-cn" })
        ?.origin,
    ).toBe("https://dev.bigmodel.cn");
    expect(
      glmCredentials({ ACP_GLM_BASE_URL: "https://api.z.ai", Z_AI_API_KEY: "sk-g" })?.origin,
    ).toBe("https://api.z.ai");
    // 非法的 base URL 回退到按 key 猜站
    expect(
      glmCredentials({ ACP_GLM_BASE_URL: "http://evil.example", Z_AI_API_KEY: "sk-g" })?.origin,
    ).toBe("https://api.z.ai");
    expect(
      glmCredentials({ ACP_GLM_BASE_URL: "https://evil.example", ZHIPU_API_KEY: "sk-cn" })?.origin,
    ).toBe("https://open.bigmodel.cn");
  });

  it("falls back to the other site when the configured site has no matching key", () => {
    // 指定了国际站却只有国内 key:key 不通用,回退国内站
    expect(
      glmCredentials({ ACP_GLM_BASE_URL: "https://api.z.ai", ZHIPU_API_KEY: "sk-cn" })?.origin,
    ).toBe("https://open.bigmodel.cn");
  });

  it("reads the team organization/project env vars case-insensitively", () => {
    const creds = glmCredentials({
      Z_AI_API_KEY: "sk-g",
      "bigmodel-organization": "org-1",
      BIGMODEL_PROJECT: "proj-1",
    });
    expect(creds?.organization).toBe("org-1");
    expect(creds?.project).toBe("proj-1");
  });
});

describe("glmWindowsOf / glmLevelOf / bizCodeOf", () => {
  it("maps TOKENS_LIMIT units 3/6/7 to the three windows in display order and skips TIME_LIMIT", () => {
    const windows = glmWindowsOf(quota);
    expect(windows.map((w) => w.id)).toEqual(["glmFiveHour", "glmWeekly", "glmMonthly"]);
    expect(windows[0]).toMatchObject({
      usedPercent: 62,
      windowDurationMins: 300,
      resetsAt: 1_795_693_919,
    });
    expect(windows[1]).toMatchObject({ usedPercent: 24, windowDurationMins: 10_080 });
    expect(windows[2]).toMatchObject({ usedPercent: 5, windowDurationMins: 43_200 });
    expect(glmLevelOf(quota)).toBe("pro");
    expect(bizCodeOf(quota)).toBe(200);
  });

  it("sorts windows into display order even when the API returns them shuffled", () => {
    const shuffled = {
      data: {
        limits: [
          { type: "TOKENS_LIMIT", unit: 7, percentage: 5, nextResetTime: 1_798_000_000_000 },
          { type: "TOKENS_LIMIT", unit: 3, percentage: 62, nextResetTime: 1_795_693_919_172 },
        ],
      },
    };
    expect(glmWindowsOf(shuffled).map((w) => w.id)).toEqual(["glmFiveHour", "glmMonthly"]);
  });

  it("marks a full window as limited and clamps the percent", () => {
    const windows = glmWindowsOf({
      data: { limits: [{ type: "TOKENS_LIMIT", unit: 3, percentage: 140, nextResetTime: null }] },
    });
    expect(windows[0]?.usedPercent).toBe(100);
    expect(windows[0]?.limited).toBe(true);
    expect(windows[0]?.resetsAt).toBe(null);
  });

  it("returns no windows for an empty or malformed body", () => {
    expect(glmWindowsOf({})).toEqual([]);
    expect(glmWindowsOf(null)).toEqual([]);
    expect(glmWindowsOf({ data: { limits: "nope" } })).toEqual([]);
    expect(glmLevelOf({})).toBe(null);
  });
});

describe("glmBalanceOf", () => {
  it("formats the cash balance in yuan on bigmodel.cn and in dollars on z.ai", () => {
    expect(glmBalanceOf(accountReport, "https://open.bigmodel.cn")).toEqual({
      balance: "¥12.50",
      available: true,
      currency: "CNY",
    });
    expect(glmBalanceOf(accountReport, "https://api.z.ai")).toEqual({
      balance: "$12.50",
      available: true,
      currency: "USD",
    });
  });

  it("accepts string amounts and marks an empty balance as unavailable", () => {
    expect(
      glmBalanceOf({ data: { availableBalance: "5" } }, "https://open.bigmodel.cn")?.balance,
    ).toBe("¥5.00");
    expect(
      glmBalanceOf({ data: { availableBalance: 0 } }, "https://open.bigmodel.cn")?.available,
    ).toBe(false);
    expect(glmBalanceOf({ data: {} }, "https://open.bigmodel.cn")).toBe(null);
    expect(glmBalanceOf(null, "https://open.bigmodel.cn")).toBe(null);
  });
});

describe("parseGlmQuota", () => {
  it("builds a subscription snapshot with windows, plan level and a money balance", () => {
    const snap = parseGlmQuota(
      "glm-acp-agent",
      "glm-acp-agent",
      { quota, balance: accountReport, origin: "https://open.bigmodel.cn" },
      1000,
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("subscription");
    expect(snap.planType).toBe("GLM Coding Plan (pro)");
    expect(snap.primary?.id).toBe("glmFiveHour");
    expect(snap.secondary?.id).toBe("glmWeekly");
    expect(snap.extra?.map((w) => w.id)).toEqual(["glmMonthly"]);
    expect(snap.credits).toEqual({
      hasCredits: true,
      unlimited: false,
      balance: "¥12.50",
      kind: "money",
    });
    expect(snap.workspace).toEqual({
      name: "open.bigmodel.cn",
      url: "https://www.bigmodel.cn/console/apikeys",
    });
  });

  it("uses the z.ai console link for the international site", () => {
    const snap = parseGlmQuota(
      "glm-acp-agent",
      "glm-acp-agent",
      { quota, balance: accountReport, origin: "https://api.z.ai" },
      1000,
    );
    expect(snap.workspace).toEqual({
      name: "api.z.ai",
      url: "https://z.ai/manage-apikey/apikey-list",
    });
    expect(snap.credits?.balance).toBe("$12.50");
  });

  it("is an apiKey snapshot with only a balance when there are no quota windows", () => {
    const snap = parseGlmQuota(
      "glm-acp-agent",
      "glm-acp-agent",
      {
        quota: { code: 200, data: { limits: [] } },
        balance: accountReport,
        origin: "https://api.z.ai",
      },
      1000,
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("apiKey");
    expect(snap.primary).toBe(null);
    expect(snap.secondary).toBe(null);
    expect(snap.planType).toBe(undefined);
    expect(snap.credits?.kind).toBe("money");
  });

  it("is a subscription snapshot without credits when the balance call failed", () => {
    const snap = parseGlmQuota(
      "glm-acp-agent",
      "glm-acp-agent",
      { quota, balance: null, origin: "https://open.bigmodel.cn" },
      1000,
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("subscription");
    expect(snap.credits).toBe(undefined);
  });

  it("is unsupported when nothing was reported", () => {
    const snap = parseGlmQuota(
      "glm-acp-agent",
      "glm-acp-agent",
      { quota: { data: { limits: [] } }, balance: { data: {} }, origin: "https://api.z.ai" },
      1000,
    );
    expect(snap.status).toBe("unsupported");
  });
});

interface Seen {
  readonly url: string;
  readonly authorization: string | undefined;
  readonly headers: Record<string, string>;
}

/** 按 URL 分流的假 fetch,并记下请求头(用来断言裸 key vs Bearer)。 */
function fakeFetch(routes: Record<string, { status: number; body: unknown }>, seen: Seen[]) {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const text = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    seen.push({ url: text, authorization: headers["authorization"], headers });
    const hit = routes[text];
    if (hit === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(hit.body), {
      status: hit.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("glm quota probe", () => {
  it("queries both endpoints with the right auth styles and merges them into one snapshot", async () => {
    const seen: Seen[] = [];
    const probe = createGlmQuotaProbe({
      fetchImpl: fakeFetch(
        {
          "https://api.z.ai/api/monitor/usage/quota/limit": { status: 200, body: quota },
          "https://api.z.ai/api/biz/account/query-customer-account-report": {
            status: 200,
            body: accountReport,
          },
        },
        seen,
      ),
    });
    const snap = await probe.probe(
      target("glm-acp-agent", ["glm-acp-agent", "acp"], { Z_AI_API_KEY: "sk-global" }),
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("subscription");
    expect(snap.primary?.id).toBe("glmFiveHour");
    expect(snap.extra?.map((w) => w.id)).toEqual(["glmMonthly"]);
    expect(snap.credits?.balance).toBe("$12.50");
    // quota/limit 是裸 key,余额接口是 Bearer
    expect(seen[0]?.url).toBe("https://api.z.ai/api/monitor/usage/quota/limit");
    expect(seen[0]?.authorization).toBe("sk-global");
    expect(seen[1]?.authorization).toBe("Bearer sk-global");
  });

  it("uses the domestic origin for ZHIPU_API_KEY and sends team headers with ?type=2", async () => {
    const seen: Seen[] = [];
    const probe = createGlmQuotaProbe({
      fetchImpl: fakeFetch(
        {
          "https://open.bigmodel.cn/api/monitor/usage/quota/limit?type=2": {
            status: 200,
            body: quota,
          },
          "https://open.bigmodel.cn/api/biz/account/query-customer-account-report": {
            status: 200,
            body: accountReport,
          },
        },
        seen,
      ),
    });
    const snap = await probe.probe(
      target("glm-acp-agent", ["glm-acp-agent"], {
        ZHIPU_API_KEY: "sk-cn",
        "bigmodel-organization": "org-1",
        "bigmodel-project": "proj-1",
      }),
    );
    expect(snap.status).toBe("ok");
    expect(snap.credits?.balance).toBe("¥12.50");
    expect(seen[0]?.url).toBe("https://open.bigmodel.cn/api/monitor/usage/quota/limit?type=2");
    expect(seen[0]?.headers["bigmodel-organization"]).toBe("org-1");
    expect(seen[0]?.headers["bigmodel-project"]).toBe("proj-1");
    expect(seen[0]?.authorization).toBe("sk-cn");
  });

  it("treats a 404 on quota as no subscription and still reports the balance as apiKey", async () => {
    const probe = createGlmQuotaProbe({
      fetchImpl: fakeFetch(
        {
          "https://api.z.ai/api/monitor/usage/quota/limit": { status: 404, body: {} },
          "https://api.z.ai/api/biz/account/query-customer-account-report": {
            status: 200,
            body: accountReport,
          },
        },
        [],
      ),
    });
    const snap = await probe.probe(
      target("glm-acp-agent", ["glm-acp-agent"], { Z_AI_API_KEY: "sk-global" }),
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("apiKey");
    expect(snap.primary).toBe(null);
    expect(snap.credits?.balance).toBe("$12.50");
  });

  it("reports unauthenticated without any key, and when the key is rejected", async () => {
    const noCreds = createGlmQuotaProbe({ fetchImpl: fakeFetch({}, []) });
    const snap = await noCreds.probe(target("glm-acp-agent", ["glm-acp-agent"]));
    expect(snap.status).toBe("unauthenticated");
    expect(snap.message).toContain("Z_AI_API_KEY");

    const rejected = createGlmQuotaProbe({
      fetchImpl: fakeFetch(
        {
          "https://open.bigmodel.cn/api/monitor/usage/quota/limit": {
            status: 401,
            body: { code: 401, message: "invalid key" },
          },
        },
        [],
      ),
    });
    const snap2 = await rejected.probe(
      target("glm-acp-agent", ["glm-acp-agent"], { ZHIPU_API_KEY: "sk-bad" }),
    );
    expect(snap2.status).toBe("unauthenticated");
    expect(snap2.message).toContain("bigmodel.cn");
  });

  it("treats a business auth error code with HTTP 200 as unauthenticated", async () => {
    const probe = createGlmQuotaProbe({
      fetchImpl: fakeFetch(
        {
          "https://api.z.ai/api/monitor/usage/quota/limit": {
            status: 200,
            body: { code: 401, message: "unauthorized" },
          },
        },
        [],
      ),
    });
    const snap = await probe.probe(
      target("glm-acp-agent", ["glm-acp-agent"], { Z_AI_API_KEY: "sk-bad" }),
    );
    expect(snap.status).toBe("unauthenticated");
  });

  it("is a default export probe with id glm", () => {
    expect(glmQuotaProbe.id).toBe("glm");
    expect(glmQuotaProbe.heavy).toBe(undefined);
    expect(glmQuotaProbe.matches(target("glm-acp-agent", ["glm-acp-agent"]))).toBe(true);
  });
});
