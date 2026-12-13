import { describe, expect, it } from "vite-plus/test";
import {
  clineApiKey,
  createClineQuotaProbe,
  formatMicroUsd,
  isClineTarget,
  parseClineQuota,
  planWindowsOf,
} from "./cline.ts";

const target = (agentId: string, provider: string, command: ReadonlyArray<string>) => ({
  agentId,
  provider,
  command,
});

/** 实测的 `GET /api/v1/users/me`(个人账号,没有组织)。 */
const user = {
  id: "usr-01KWB5ZBR5PWP78ZW5ZC5GD4CG",
  email: "someone@example.com",
  displayName: "kart jim",
  organizations: [],
};

/** 实测的 `GET /api/v1/users/{id}/balance`:`balance` 是微美元,467854 = $0.4679。 */
const balance = { userId: user.id, balance: 467_854 };

/** 没有订阅时 `/users/me/plan` 和 `/users/me/plan/usage-limits` 都是 404 加这句话。 */
const noPlan = { data: null, error: "no plan history found for user", success: false };

/** ClinePass 的套餐(字段按 cline-usage-tool 记录的形状)。 */
const clinePassPlan = {
  planHistoryId: "ph_01",
  userId: user.id,
  plan: {
    id: "pln_01",
    name: "clinepass",
    displayName: "ClinePass",
    isActive: true,
    entitlements: {
      cline_pass: {
        enabled: true,
        inferenceCapThreshold: {
          last5HoursUsageCostUSDPerUser: 2.5,
          last7daysUsageCostUSDPerUser: 10,
          last30daysUsageCostUSDPerUser: 30,
        },
      },
    },
  },
  currentPeriodEnd: "2027-01-13T00:00:00.000Z",
};

const usageLimits = {
  limits: [
    { type: "five_hour", percentUsed: 20, resetsAt: "2026-12-13T15:00:00.000Z" },
    { type: "weekly", percentUsed: 45.5, resetsAt: "2026-12-14T00:00:00.000Z" },
    { type: "monthly", percentUsed: 100, resetsAt: "2027-01-01T00:00:00.000Z" },
  ],
};

describe("isClineTarget", () => {
  it("matches the preset, the managed bin, npx launchers and registry installs", () => {
    expect(isClineTarget(target("cline", "cline", ["cline", "--acp"]))).toBe(true);
    expect(isClineTarget(target("x", "registry", ["/Users/me/.bin/cline"]))).toBe(true);
    expect(isClineTarget(target("x", "registry", ["npx", "-y", "cline@3.0.76", "--acp"]))).toBe(
      true,
    );
    expect(
      isClineTarget(
        target("x", "registry", [
          "/Users/me/Library/Application Support/zulv/data/tools/registry-cline/3.0.76/node_modules/.bin/cline",
        ]),
      ),
    ).toBe(true);
    expect(
      isClineTarget(target("x", "registry", ["node", "/opt/node_modules/cline/dist/index.js"])),
    ).toBe(true);
  });

  it("does not match other agents or unrelated packages", () => {
    expect(isClineTarget(target("claude", "claude", ["claude-agent-acp"]))).toBe(false);
    expect(isClineTarget(target("x", "custom", ["npx", "-y", "@acme/cline-tool"]))).toBe(false);
    expect(isClineTarget(target("x", "custom", ["npx", "-y", "cline-acp"]))).toBe(false);
    expect(isClineTarget(target("x", "custom", []))).toBe(false);
  });
});

describe("clineApiKey", () => {
  it("reads CLINE_API_KEY from the launch environment and ignores blanks", () => {
    expect(clineApiKey({ CLINE_API_KEY: " key-1 " })).toBe("key-1");
    expect(clineApiKey({ CLINE_API_KEY: "   " })).toBeNull();
    expect(clineApiKey({})).toBeNull();
  });
});

describe("formatMicroUsd", () => {
  it("shows micro-dollars the way the dashboard does", () => {
    expect(formatMicroUsd(467_854)).toBe("$0.4679");
    expect(formatMicroUsd(500_000)).toBe("$0.5000");
    expect(formatMicroUsd(0)).toBe("$0.0000");
  });
});

describe("parseClineQuota", () => {
  it("reports a pay-as-you-go account as a credit balance with no windows", () => {
    const snapshot = parseClineQuota(
      "cline",
      "cline",
      { user, balance, plan: null, limits: null },
      1,
    );
    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("unknown");
    expect(snapshot.credits).toEqual({
      hasCredits: true,
      unlimited: false,
      balance: "$0.4679",
      kind: "money",
    });
    expect(snapshot.primary ?? null).toBeNull();
    expect(snapshot.secondary ?? null).toBeNull();
    expect(snapshot.extra).toBeUndefined();
    expect(snapshot.email).toBe("someone@example.com");
    expect(snapshot.planType).toBeUndefined();
    expect(snapshot.workspace).toEqual({
      name: "someone@example.com",
      url: "https://app.cline.bot/dashboard/account?tab=credits",
    });
  });

  it("puts the ClinePass windows in order and fills their caps from the plan", () => {
    const snapshot = parseClineQuota(
      "cline",
      "cline",
      { user, balance, plan: clinePassPlan, limits: usageLimits },
      1,
    );
    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("subscription");
    expect(snapshot.planType).toBe("ClinePass");
    expect(snapshot.primary).toMatchObject({
      id: "clineFiveHour",
      windowDurationMins: 300,
      usedPercent: 20,
      used: 0.5,
      limit: 2.5,
      unit: "usd",
      resetsAt: Math.floor(Date.parse("2026-12-13T15:00:00.000Z") / 1000),
    });
    expect(snapshot.secondary).toMatchObject({
      id: "clineWeekly",
      windowDurationMins: 10_080,
      usedPercent: 45.5,
      used: 4.55,
      limit: 10,
    });
    expect(snapshot.extra).toHaveLength(1);
    expect(snapshot.extra?.[0]).toMatchObject({
      id: "clineMonthly",
      windowDurationMins: 43_200,
      usedPercent: 100,
      limit: 30,
      limited: true,
    });
    // 余额照旧显示,订阅和按量付费的花费共用这个池子
    expect(snapshot.credits?.balance).toBe("$0.4679");
  });

  it("prefers the organization balance and names the workspace after it", () => {
    const snapshot = parseClineQuota(
      "cline",
      "cline",
      {
        user: {
          ...user,
          organizations: [{ organizationId: "org_1", name: "Acme", active: true, roles: [] }],
        },
        balance,
        organizationBalance: { organizationId: "org_1", balance: 1_250_000 },
        plan: null,
        limits: null,
      },
      1,
    );
    expect(snapshot.credits?.balance).toBe("$1.2500");
    expect(snapshot.workspace?.name).toBe("Acme");
  });

  it("is unsupported when neither a balance nor a window came back", () => {
    expect(
      parseClineQuota("cline", "cline", { user, balance: null, plan: null, limits: null }, 1)
        .status,
    ).toBe("unsupported");
  });
});

describe("planWindowsOf", () => {
  it("keeps unknown window types with the name the API gave them", () => {
    const windows = planWindowsOf(
      { limits: [{ type: "daily", percentUsed: 12, resetsAt: "nope" }] },
      null,
    );
    expect(windows).toEqual([
      { usedPercent: 12, windowDurationMins: null, resetsAt: null, label: "daily" },
    ]);
  });

  it("falls back to plain percentages when the plan has no caps", () => {
    const windows = planWindowsOf({ limits: [{ type: "five_hour", percentUsed: 30 }] }, null);
    expect(windows).toEqual([
      {
        usedPercent: 30,
        windowDurationMins: 300,
        resetsAt: null,
        id: "clineFiveHour",
      },
    ]);
  });
});

describe("clineQuotaProbe", () => {
  const requests: string[] = [];
  const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  /** 按路径回响应;`seen` 记下实际打的地址和 Authorization。 */
  function fakeFetch(routes: Readonly<Record<string, () => Response>>) {
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const impl = (async (url: string, init: RequestInit) => {
      const path = url.replace("https://api.cline.bot", "");
      requests.push(path);
      seen.push({ url: path, auth: (init.headers as Record<string, string>).authorization });
      const handler = routes[path];
      if (handler === undefined) return respond({ error: "not found" }, 404);
      return handler();
    }) as typeof fetch;
    return { seen, impl };
  }

  const payAsYouGo = (): Readonly<Record<string, () => Response>> => ({
    "/api/v1/users/me": () => respond({ data: user, success: true }),
    [`/api/v1/users/${user.id}/balance`]: () => respond({ data: balance, success: true }),
    "/api/v1/users/me/plan": () => respond(noPlan, 404),
    "/api/v1/users/me/plan/usage-limits": () => respond(noPlan, 404),
  });

  it("asks the account, balance and plan endpoints with the API key", async () => {
    const { seen, impl } = fakeFetch(payAsYouGo());
    const probe = createClineQuotaProbe({ fetchImpl: impl });
    const snapshot = await probe.probe({
      agentId: "cline",
      provider: "cline",
      command: ["cline", "--acp"],
      env: { CLINE_API_KEY: "key-1" },
    });
    expect(seen.map((item) => item.url)).toEqual([
      "/api/v1/users/me",
      `/api/v1/users/${user.id}/balance`,
      "/api/v1/users/me/plan",
      "/api/v1/users/me/plan/usage-limits",
    ]);
    expect(seen.every((item) => item.auth === "Bearer key-1")).toBe(true);
    expect(snapshot.status).toBe("ok");
    expect(snapshot.credits?.balance).toBe("$0.4679");
  });

  it("reads the ClinePass windows for a subscribed account", async () => {
    const { impl } = fakeFetch({
      ...payAsYouGo(),
      "/api/v1/users/me/plan": () => respond({ data: clinePassPlan, success: true }),
      "/api/v1/users/me/plan/usage-limits": () => respond({ data: usageLimits, success: true }),
    });
    const probe = createClineQuotaProbe({ fetchImpl: impl });
    const snapshot = await probe.probe({
      agentId: "cline",
      provider: "cline",
      command: ["cline"],
      env: { CLINE_API_KEY: "key-1" },
    });
    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("subscription");
    expect(snapshot.primary?.id).toBe("clineFiveHour");
    expect(snapshot.secondary?.id).toBe("clineWeekly");
    expect(snapshot.extra?.[0]?.id).toBe("clineMonthly");
  });

  it("asks for the organization balance when the account sits on one", async () => {
    const { seen, impl } = fakeFetch({
      "/api/v1/users/me": () =>
        respond({
          data: {
            ...user,
            organizations: [{ organizationId: "org_1", name: "Acme", active: true }],
          },
          success: true,
        }),
      [`/api/v1/users/${user.id}/balance`]: () => respond({ data: balance, success: true }),
      "/api/v1/organizations/org_1/balance": () =>
        respond({ data: { organizationId: "org_1", balance: 1_250_000 }, success: true }),
      "/api/v1/users/me/plan": () => respond(noPlan, 404),
      "/api/v1/users/me/plan/usage-limits": () => respond(noPlan, 404),
    });
    const probe = createClineQuotaProbe({ fetchImpl: impl });
    const snapshot = await probe.probe({
      agentId: "cline",
      provider: "cline",
      command: ["cline"],
      env: { CLINE_API_KEY: "key-1" },
    });
    expect(seen.map((item) => item.url)).toContain("/api/v1/organizations/org_1/balance");
    expect(snapshot.credits?.balance).toBe("$1.2500");
  });

  it("does not call anything without a key and says where to create one", async () => {
    const probe = createClineQuotaProbe({
      fetchImpl: (async () => {
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });
    const snapshot = await probe.probe({
      agentId: "cline",
      provider: "cline",
      command: ["cline"],
      env: {},
    });
    expect(snapshot.status).toBe("unauthenticated");
    expect(snapshot.message).toContain("app.cline.bot");
    expect(snapshot.message).toContain("CLINE_API_KEY");
  });

  it("reads a rejected key as unauthenticated and other failures as errors", async () => {
    const rejected = createClineQuotaProbe({
      fetchImpl: fakeFetch({
        "/api/v1/users/me": () => respond({ error: "Unauthorized" }, 401),
      }).impl,
    });
    const rejectedSnapshot = await rejected.probe({
      agentId: "cline",
      provider: "cline",
      command: ["cline"],
      env: { CLINE_API_KEY: "bad" },
    });
    expect(rejectedSnapshot.status).toBe("unauthenticated");
    expect(rejectedSnapshot.message).toContain("rejected the API key");

    const broken = createClineQuotaProbe({
      fetchImpl: fakeFetch({
        "/api/v1/users/me": () => respond({ data: user, success: true }),
        [`/api/v1/users/${user.id}/balance`]: () => respond({ error: "boom" }, 500),
      }).impl,
    });
    const brokenSnapshot = await broken.probe({
      agentId: "cline",
      provider: "cline",
      command: ["cline"],
      env: { CLINE_API_KEY: "key-1" },
    });
    expect(brokenSnapshot.status).toBe("error");
    expect(brokenSnapshot.message).toContain("HTTP 500");
  });
});
