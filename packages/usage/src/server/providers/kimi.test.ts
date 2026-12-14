import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  boosterBalanceOf,
  codingWindowsOf,
  createKimiQuotaProbe,
  isKimiTarget,
  kimiCredentials,
  parseKimiQuota,
  parseTomlSections,
  platformBalanceOf,
  resetEpochOf,
} from "./kimi.ts";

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

/** 临时 HOME,里面可以放一份 ~/.kimi/config.toml。 */
function homeWithConfig(config: string | null): string {
  const home = mkdtempSync(join(tmpdir(), "zulv-kimi-quota-"));
  if (config !== null) {
    mkdirSync(join(home, ".kimi"), { recursive: true });
    writeFileSync(join(home, ".kimi", "config.toml"), config);
  }
  return home;
}

const CONFIG = `
default_model = "moonshot-cn/kimi-k2.6"

[providers."managed:moonshot-cn"]
base_url = "https://api.moonshot.cn/v1"
api_key = "sk-platform-key"

[providers."kimi-code-plan-cn"]
api = "https://api.kimi.com/coding/v1"
api_key = "sk-coding-key"
`;

/** 实测的 `{codingBase}/usages` 响应(5 小时 / 每周 / 每月总额 / 每月 Coding + 加油包)。 */
const usages = {
  usages: {
    limit_5h: { used_ratio: 0.42, reset_time: 1_800_000_000 },
    limit_7d: { used_ratio: "0.1", reset_time: "2026-12-31T16:00:00Z" },
    limit_month_total: { used_ratio: 0.77, reset_time: 1_800_000_000_000 },
  },
  boosterWallet: {
    balanceCents: 12345,
    totalCents: 50000,
    monthlyChargeLimitEnabled: true,
    monthlyChargeLimitCents: 10000,
    monthlyUsedCents: 0,
    currency: "CNY",
  },
};

const balance = {
  available_balance: 76.77398,
  cash_balance: 76.77398,
  voucher_balance: 0,
  is_available: true,
};

describe("isKimiTarget", () => {
  it("matches the registry ids, the kimi bin and npx launchers, and nothing else", () => {
    expect(isKimiTarget(target("kimi-code", ["kimi", "acp"]))).toBe(true);
    expect(isKimiTarget(target("kimi", ["kimi", "acp"]))).toBe(true);
    expect(isKimiTarget(target("x", ["/usr/local/bin/kimi"]))).toBe(true);
    expect(isKimiTarget(target("x", ["npx", "-y", "@moonshot-ai/kimi-code@2.10.0", "acp"]))).toBe(
      true,
    );
    expect(isKimiTarget(target("x", ["node", "/opt/kimi-code/dist/main.mjs"]))).toBe(true);
    expect(isKimiTarget(target("x", ["node", "/opt/kimchi/dist/main.mjs"]))).toBe(false);
    expect(isKimiTarget(target("codex", ["codex-acp"]))).toBe(false);
    expect(isKimiTarget(target("x", ["npx", "-y", "@acme/other", "kimi"]))).toBe(true);
    expect(isKimiTarget(target("x", ["npx", "-y", "kimchi"]))).toBe(false);
  });
});

describe("parseTomlSections / kimiCredentials", () => {
  it("reads provider sections with quoted names and falls back to env vars", () => {
    const sections = parseTomlSections(CONFIG);
    expect(sections.get("providers.managed:moonshot-cn")?.get("api_key")).toBe("sk-platform-key");
    expect(sections.get("providers.kimi-code-plan-cn")?.get("api")).toBe(
      "https://api.kimi.com/coding/v1",
    );

    const home = homeWithConfig(CONFIG);
    const creds = kimiCredentials({}, home);
    expect(creds.coding).toEqual({ key: "sk-coding-key", base: "https://api.kimi.com/coding/v1" });
    expect(creds.platform).toEqual({ key: "sk-platform-key", base: "https://api.moonshot.cn/v1" });

    // 没有配置文件时用环境变量,base 走默认地址
    const fromEnv = kimiCredentials(
      { KIMI_API_KEY: "sk-env-coding", MOONSHOT_API_KEY: "sk-env-platform" },
      homeWithConfig(null),
    );
    expect(fromEnv.coding?.base).toBe("https://api.kimi.com/coding/v1");
    expect(fromEnv.platform?.base).toBe("https://api.moonshot.cn/v1");
    expect(kimiCredentials({}, homeWithConfig(null)).coding).toBe(null);
  });
});

describe("resetEpochOf", () => {
  it("accepts epoch seconds, epoch millis and ISO strings", () => {
    expect(resetEpochOf(1_800_000_000)).toBe(1_800_000_000);
    expect(resetEpochOf(1_800_000_000_000)).toBe(1_800_000_000);
    expect(resetEpochOf("2026-12-31T16:00:00Z")).toBe(
      Math.floor(Date.parse("2026-12-31T16:00:00Z") / 1000),
    );
    expect(resetEpochOf("not a date")).toBe(null);
    expect(resetEpochOf(42)).toBe(null);
  });
});

describe("codingWindowsOf", () => {
  it("maps the four usage entries to windows in display order", () => {
    const windows = codingWindowsOf(usages);
    expect(windows.map((w) => w.id)).toEqual(["kimiFiveHour", "kimiWeekly", "kimiMonthTotal"]);
    expect(windows[0]).toMatchObject({
      usedPercent: 42,
      windowDurationMins: 300,
      resetsAt: 1_800_000_000,
    });
    expect(windows[1]?.usedPercent).toBe(10);
    expect(windows[2]?.windowDurationMins).toBe(43_200);
  });

  it("marks a full window as limited and clamps the percent", () => {
    const windows = codingWindowsOf({
      usages: { limit_5h: { used_ratio: 1.4, reset_time: null } },
    });
    expect(windows[0]?.usedPercent).toBe(100);
    expect(windows[0]?.limited).toBe(true);
  });
});

describe("platformBalanceOf / boosterBalanceOf", () => {
  it("formats the moonshot balance in yuan with the voucher", () => {
    // 真实接口包一层 {"code":0,"data":{…}} 信封
    expect(platformBalanceOf({ code: 0, data: balance })).toEqual({
      balance: "¥76.77",
      available: true,
    });
    expect(platformBalanceOf(balance)).toEqual({ balance: "¥76.77", available: true });
    expect(
      platformBalanceOf({ ...balance, available_balance: 0, is_available: false })?.available,
    ).toBe(false);
    expect(platformBalanceOf({ available_balance: "5", voucher_balance: "1.5" })?.balance).toBe(
      "¥5.00 / ¥1.50 (voucher)",
    );
    expect(platformBalanceOf({})).toBe(null);
  });

  it("formats the booster wallet cents as yuan", () => {
    expect(boosterBalanceOf(usages)?.balance).toBe("¥123.45");
    expect(boosterBalanceOf({})).toBe(null);
  });
});

describe("parseKimiQuota", () => {
  it("builds a subscription snapshot with windows and a money balance", () => {
    const snap = parseKimiQuota("kimi-code", "kimi-code", { coding: usages, balance }, 1000);
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("subscription");
    expect(snap.planType).toBe("Kimi For Coding");
    expect(snap.primary?.id).toBe("kimiFiveHour");
    expect(snap.secondary?.id).toBe("kimiWeekly");
    expect(snap.extra?.map((w) => w.id)).toEqual(["kimiMonthTotal"]);
    expect(snap.credits).toEqual({
      hasCredits: true,
      unlimited: false,
      balance: "¥76.77",
      kind: "money",
    });
    expect(snap.workspace?.url).toBe("https://platform.moonshot.cn/console");
  });

  it("falls back to booster wallet when there is no platform balance", () => {
    const snap = parseKimiQuota("kimi-code", "kimi-code", { coding: usages, balance: null }, 1000);
    expect(snap.credits?.balance).toBe("¥123.45");
  });

  it("is an apiKey snapshot with only a balance and no windows", () => {
    const snap = parseKimiQuota("kimi-code", "kimi-code", { coding: null, balance }, 1000);
    expect(snap.accountType).toBe("apiKey");
    expect(snap.primary).toBe(null);
    expect(snap.credits?.kind).toBe("money");
  });

  it("is unsupported when nothing was reported", () => {
    const snap = parseKimiQuota("kimi-code", "kimi-code", { coding: {}, balance: {} }, 1000);
    expect(snap.status).toBe("unsupported");
  });
});

/** 按 URL 分流的假 fetch。 */
function fakeFetch(routes: Record<string, { status: number; body: unknown }>) {
  return (async (url: string | URL | Request) => {
    const text = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const hit = routes[text];
    if (hit === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(hit.body), {
      status: hit.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

describe("kimi quota probe", () => {
  it("queries both endpoints and merges them into one snapshot", async () => {
    const probe = createKimiQuotaProbe({
      home: homeWithConfig(CONFIG),
      fetchImpl: fakeFetch({
        "https://api.kimi.com/coding/v1/usages": { status: 200, body: usages },
        "https://api.moonshot.cn/v1/users/me/balance": { status: 200, body: balance },
      }),
    });
    const snap = await probe.probe(target("kimi-code", ["kimi", "acp"]));
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("subscription");
    expect(snap.primary?.id).toBe("kimiFiveHour");
    expect(snap.credits?.balance).toBe("¥76.77");
  });

  it("treats a 404 on the coding endpoint as no subscription and still reports the balance", async () => {
    const probe = createKimiQuotaProbe({
      home: homeWithConfig(null),
      fetchImpl: fakeFetch({
        "https://api.kimi.com/coding/v1/usages": {
          status: 404,
          body: { error: { message: "no plan" } },
        },
        "https://api.moonshot.cn/v1/users/me/balance": { status: 200, body: balance },
      }),
    });
    const snap = await probe.probe(
      target("kimi-code", ["kimi", "acp"], {
        KIMI_API_KEY: "sk-coding",
        MOONSHOT_API_KEY: "sk-platform",
      }),
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("apiKey");
    expect(snap.primary).toBe(null);
    expect(snap.credits?.balance).toBe("¥76.77");
  });

  it("reports unauthenticated without any credentials, and when a key is rejected", async () => {
    const noCreds = createKimiQuotaProbe({ home: homeWithConfig(null), fetchImpl: fakeFetch({}) });
    const snap = await noCreds.probe(target("kimi-code", ["kimi", "acp"]));
    expect(snap.status).toBe("unauthenticated");
    expect(snap.message).toContain("KIMI_API_KEY");

    const rejected = createKimiQuotaProbe({
      home: homeWithConfig(null),
      fetchImpl: fakeFetch({
        "https://api.moonshot.cn/v1/users/me/balance": {
          status: 401,
          body: { error: { message: "Invalid Authentication" } },
        },
      }),
    });
    const snap2 = await rejected.probe(
      target("kimi-code", ["kimi", "acp"], { MOONSHOT_API_KEY: "sk-bad" }),
    );
    expect(snap2.status).toBe("unauthenticated");
    expect(snap2.message).toContain("MOONSHOT_API_KEY");
  });
});
