import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vite-plus/test";
import {
  createKiloQuotaProbe,
  isKiloTarget,
  kiloCredential,
  kiloDataDir,
  parseKiloPass,
  parseKiloQuota,
  parseSubscriptions,
  parseUsageWindows,
  quotaWindowOf,
  trpcUrl,
} from "./kilo.ts";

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

/** 临时 XDG_DATA_HOME,可在里面放 kilo/auth.json 和 kilo/kilo.db。 */
function xdgHome(): string {
  return mkdtempSync(join(tmpdir(), "zulv-kilo-quota-"));
}

function writeAuthJson(xdg: string, entry: unknown): void {
  mkdirSync(join(xdg, "kilo"), { recursive: true });
  writeFileSync(join(xdg, "kilo", "auth.json"), JSON.stringify({ kilo: entry }));
}

function writeAccountDb(xdg: string): void {
  mkdirSync(join(xdg, "kilo"), { recursive: true });
  const db = new DatabaseSync(join(xdg, "kilo", "kilo.db"));
  db.exec(
    "CREATE TABLE account_state (id INTEGER PRIMARY KEY, active_account_id TEXT, active_org_id TEXT);" +
      "CREATE TABLE account (id TEXT PRIMARY KEY, email TEXT NOT NULL, url TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, token_expiry INTEGER);" +
      "CREATE TABLE control_account (email TEXT NOT NULL, url TEXT NOT NULL, access_token TEXT NOT NULL, refresh_token TEXT NOT NULL, token_expiry INTEGER, active INTEGER NOT NULL);",
  );
  db.prepare("INSERT INTO account VALUES (?, ?, ?, ?, ?, ?)").run(
    "acc-1",
    "dev@kilo.ai",
    "https://api.kilo.ai",
    "db-access-token",
    "db-refresh-token",
    4_000_000_000_000,
  );
  db.prepare("INSERT INTO account_state VALUES (1, ?, NULL)").run("acc-1");
  db.close();
}

describe("isKiloTarget", () => {
  it("matches the registry id, the kilo bin and npx launchers, and nothing else", () => {
    expect(isKiloTarget(target("kilo", ["/opt/zulv/tools/kilo/7.8.32/kilo", "acp"]))).toBe(true);
    expect(isKiloTarget(target("kilo-code", ["kilo", "acp"]))).toBe(true);
    expect(isKiloTarget(target("x", ["kilo.exe", "acp"]))).toBe(true);
    expect(isKiloTarget(target("x", ["npx", "-y", "@kilocode/cli@7.8.32", "acp"]))).toBe(true);
    expect(isKiloTarget(target("x", ["node", "/opt/kilo/dist/main.mjs"]))).toBe(false);
    expect(isKiloTarget(target("codex", ["codex-acp"]))).toBe(false);
    expect(isKiloTarget(target("x", ["npx", "-y", "@acme/other"]))).toBe(false);
  });
});

describe("kiloDataDir / kiloCredential", () => {
  it("uses XDG_DATA_HOME when set, otherwise ~/.local/share", () => {
    expect(kiloDataDir({ XDG_DATA_HOME: "/tmp/xdg" }, "/home/u")).toBe("/tmp/xdg/kilo");
    expect(kiloDataDir({}, "/home/u")).toBe("/home/u/.local/share/kilo");
    expect(kiloDataDir({ XDG_DATA_HOME: "~/xdg" }, "/home/u")).toBe("/home/u/xdg/kilo");
  });

  it("reads KILO_AUTH_CONTENT first, then auth.json, then kilo.db", () => {
    const xdg = xdgHome();
    writeAuthJson(xdg, { type: "api", key: "file-key" });
    writeAccountDb(xdg);

    // 环境变量优先
    const fromEnv = kiloCredential(
      {
        XDG_DATA_HOME: xdg,
        KILO_AUTH_CONTENT: JSON.stringify({ kilo: { type: "api", key: "env-key" } }),
      },
      "/nonexistent",
    );
    expect(fromEnv?.token).toBe("env-key");

    // auth.json 其次
    const fromFile = kiloCredential({ XDG_DATA_HOME: xdg }, "/nonexistent");
    expect(fromFile?.token).toBe("file-key");

    // 只有 db 时读 db
    const xdg2 = xdgHome();
    writeAccountDb(xdg2);
    const fromDb = kiloCredential({ XDG_DATA_HOME: xdg2 }, "/nonexistent");
    expect(fromDb).toMatchObject({
      token: "db-access-token",
      refresh: "db-refresh-token",
      expiresAtMs: 4_000_000_000_000,
      server: "https://api.kilo.ai",
      email: "dev@kilo.ai",
    });

    // oauth 形态带过期时间
    const xdg3 = xdgHome();
    writeAuthJson(xdg3, {
      type: "oauth",
      access: "oauth-access",
      refresh: "oauth-refresh",
      expires: 123,
    });
    expect(kiloCredential({ XDG_DATA_HOME: xdg3 }, "/nonexistent")).toMatchObject({
      token: "oauth-access",
      refresh: "oauth-refresh",
      expiresAtMs: 123,
    });

    expect(kiloCredential({ XDG_DATA_HOME: xdgHome() }, "/nonexistent")).toBe(null);
  });
});

describe("trpcUrl", () => {
  it("builds GET urls with encoded input and the kiloPass batch form", () => {
    expect(trpcUrl("https://api.kilo.ai/", "codingPlans.listSubscriptions")).toBe(
      "https://api.kilo.ai/api/trpc/codingPlans.listSubscriptions",
    );
    const usage = trpcUrl("https://api.kilo.ai", "codingPlans.getUsage", {
      subscriptionId: "sub 1",
    });
    expect(usage.startsWith("https://api.kilo.ai/api/trpc/codingPlans.getUsage?input=")).toBe(true);
    const url = new URL(usage);
    expect(JSON.parse(url.searchParams.get("input") ?? "")).toEqual({ subscriptionId: "sub 1" });
    const pass = new URL(trpcUrl("https://api.kilo.ai", "kiloPass.getState"));
    expect(pass.pathname).toBe("/api/trpc/kiloPass.getState");
    expect(pass.searchParams.get("batch")).toBe("1");
    expect(JSON.parse(pass.searchParams.get("input") ?? "")).toEqual({ "0": null });
  });
});

const subscriptionsReply = {
  result: {
    data: {
      json: [
        {
          id: "sub-1",
          planId: "pro",
          planName: "Kilo Pro",
          providerName: "Kilo",
          providerId: "kilo",
          canQueryUsage: true,
          hasInstalledByokKey: false,
          status: "active",
          cancelAtPeriodEnd: false,
        },
        { id: "sub-2", planName: "Old", canQueryUsage: true, status: "canceled" },
      ],
    },
  },
};

const usageReply = {
  result: {
    data: {
      json: {
        schemaVersion: 1,
        fetchedAt: "2026-01-01T00:00:00Z",
        subscription: {
          id: "sub-1",
          planName: "Kilo Pro",
          providerId: "kilo",
          providerName: "Kilo",
          windows: [
            {
              id: "five_hour",
              remainingPercent: 58,
              resetsAt: "2026-01-01T05:00:00Z",
              period: { unit: "hour", value: 5 },
            },
            {
              id: "weekly",
              remainingPercent: 100,
              resetsAt: "2026-01-05T00:00:00Z",
              period: { unit: "week", value: 1 },
            },
            {
              id: "monthly",
              remainingPercent: 0,
              resetsAt: "2026-02-01T00:00:00Z",
              period: { unit: "month", value: 1 },
            },
          ],
        },
      },
    },
  },
};

const passReply = {
  result: { data: { json: { subscription: null } } },
};

const passLiveReply = [
  {
    result: {
      data: {
        json: {
          subscription: {
            status: "active",
            currentPeriodBaseCreditsUsd: 20,
            currentPeriodUsageUsd: 5.5,
            currentPeriodBonusCreditsUsd: 10,
            nextBillingAt: "2026-02-01T00:00:00Z",
          },
        },
      },
    },
  },
];

describe("parse functions", () => {
  it("parseSubscriptions keeps only live subscriptions and flags canQueryUsage", () => {
    const subs = parseSubscriptions(subscriptionsReply);
    expect(subs).toEqual([
      { id: "sub-1", planName: "Kilo Pro", canQueryUsage: true, status: "active" },
    ]);
    expect(parseSubscriptions({ error: { message: "boom" } })).toEqual([]);
    expect(parseSubscriptions(null)).toEqual([]);
  });

  it("quotaWindowOf maps remainingPercent/period/resetsAt", () => {
    const windows = parseUsageWindows(usageReply);
    expect(windows).toHaveLength(3);
    expect(windows[0]).toMatchObject({
      usedPercent: 42,
      windowDurationMins: 300,
      resetsAt: Math.floor(Date.parse("2026-01-01T05:00:00Z") / 1000),
    });
    expect(windows[1]?.windowDurationMins).toBe(10_080);
    expect(windows[2]?.windowDurationMins).toBe(43_200);
    expect(windows[2]?.usedPercent).toBe(100);
    expect(windows[2]?.limited).toBe(true);
    expect(quotaWindowOf({ remainingPercent: 12.34 })?.usedPercent).toBe(87.7);
    expect(quotaWindowOf({})).toBe(null);
  });

  it("parseKiloPass reads live passes and rejects canceled ones", () => {
    const pass = parseKiloPass(passLiveReply);
    expect(pass).toEqual({
      baseCreditsUsd: 20,
      usageCreditsUsd: 5.5,
      bonusCreditsUsd: 10,
      nextBillingAt: Math.floor(Date.parse("2026-02-01T00:00:00Z") / 1000),
    });
    expect(parseKiloPass(passReply)).toBe(null);
    expect(
      parseKiloPass([
        {
          result: {
            data: {
              json: {
                subscription: {
                  status: "canceled",
                  currentPeriodBaseCreditsUsd: 1,
                  currentPeriodUsageUsd: 1,
                },
              },
            },
          },
        },
      ]),
    ).toBe(null);
  });
});

describe("parseKiloQuota", () => {
  it("builds a subscription snapshot with windows and pass credits", () => {
    const windows = parseUsageWindows(usageReply);
    const snap = parseKiloQuota(
      "kilo",
      "kilo",
      { planName: "Kilo Pro", windows, kiloPass: parseKiloPass(passLiveReply) },
      1000,
      "dev@kilo.ai",
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("subscription");
    expect(snap.planType).toBe("Kilo Pro");
    expect(snap.email).toBe("dev@kilo.ai");
    expect(snap.primary?.usedPercent).toBe(42);
    expect(snap.secondary?.usedPercent).toBe(0);
    expect(snap.extra).toHaveLength(1);
    expect(snap.credits).toEqual({
      hasCredits: true,
      unlimited: false,
      balance: "$24.50",
      kind: "money",
    });
    expect(snap.workspace?.url).toBe("https://app.kilo.ai/usage");
  });

  it("draws the Kilo Pass as a monthly usd window when there are no plan windows", () => {
    const snap = parseKiloQuota(
      "kilo",
      "kilo",
      { planName: null, windows: [], kiloPass: parseKiloPass(passLiveReply) },
      1000,
    );
    expect(snap.accountType).toBe("subscription");
    expect(snap.primary).toMatchObject({
      usedPercent: Math.round((5.5 / 30) * 1000) / 10,
      used: 5.5,
      limit: 30,
      unit: "usd",
      windowDurationMins: 43_200,
    });
    expect(snap.credits?.balance).toBe("$24.50");
  });

  it("is an apiKey snapshot when neither plans nor pass exist", () => {
    const snap = parseKiloQuota(
      "kilo",
      "kilo",
      { planName: null, windows: [], kiloPass: null },
      1000,
    );
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("apiKey");
    expect(snap.primary).toBe(null);
    expect(snap.credits).toBeUndefined();
  });
});

/** 按 pathname(+input 里的 subscriptionId)分流的假 fetch,并记录每个请求的 Authorization 头。 */
function fakeFetch(routes: Record<string, { status: number; body: unknown }>) {
  const seen: string[] = [];
  const impl = (async (url: string | URL | Request) => {
    const text = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    const parsed = new URL(text);
    const key = parsed.pathname;
    seen.push(`${key}`);
    const hit = routes[key];
    if (hit === undefined) return new Response("not found", { status: 404 });
    return new Response(JSON.stringify(hit.body), {
      status: hit.status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { impl, seen };
}

describe("kilo quota probe", () => {
  it("queries subscriptions, usage and kilo pass and merges them into one snapshot", async () => {
    const xdg = xdgHome();
    writeAuthJson(xdg, { type: "api", key: "kilo-key" });
    const { impl } = fakeFetch({
      "/api/trpc/codingPlans.listSubscriptions": { status: 200, body: subscriptionsReply },
      "/api/trpc/codingPlans.getUsage": { status: 200, body: usageReply },
      "/api/trpc/kiloPass.getState": { status: 200, body: passLiveReply },
    });
    const probe = createKiloQuotaProbe({ home: "/nonexistent", fetchImpl: impl });
    const snap = await probe.probe(target("kilo", ["kilo", "acp"], { XDG_DATA_HOME: xdg }));
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("subscription");
    expect(snap.planType).toBe("Kilo Pro");
    expect(snap.primary?.usedPercent).toBe(42);
    expect(snap.secondary?.usedPercent).toBe(0);
    expect(snap.extra?.[0]?.limited).toBe(true);
    expect(snap.credits?.balance).toBe("$24.50");
  });

  it("reports unauthenticated without credentials and when the token is rejected", async () => {
    const { impl } = fakeFetch({});
    const noCreds = createKiloQuotaProbe({ home: "/nonexistent", fetchImpl: impl });
    const snap = await noCreds.probe(target("kilo", ["kilo", "acp"], { XDG_DATA_HOME: xdgHome() }));
    expect(snap.status).toBe("unauthenticated");
    expect(snap.message).toContain("kilo auth login");

    const xdg = xdgHome();
    writeAuthJson(xdg, { type: "api", key: "bad-key" });
    const rejected = createKiloQuotaProbe({
      home: "/nonexistent",
      fetchImpl: fakeFetch({
        "/api/trpc/codingPlans.listSubscriptions": { status: 401, body: { error: "unauthorized" } },
        "/api/trpc/kiloPass.getState": { status: 200, body: passReply },
      }).impl,
    });
    const snap2 = await rejected.probe(target("kilo", ["kilo", "acp"], { XDG_DATA_HOME: xdg }));
    expect(snap2.status).toBe("unauthenticated");
  });

  it("refreshes an expired oauth token before querying", async () => {
    const xdg = xdgHome();
    writeAuthJson(xdg, {
      type: "oauth",
      access: "old-token",
      refresh: "refresh-1",
      expires: 1, // 已过期
    });
    const authHeaders: (string | null)[] = [];
    const impl = (async (url: string | URL | Request, init?: RequestInit) => {
      const text = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      authHeaders.push(
        (init?.headers as Record<string, string> | undefined)?.authorization ?? null,
      );
      const parsed = new URL(text);
      if (parsed.pathname === "/auth/device/token") {
        return new Response(
          JSON.stringify({
            access_token: "new-token",
            expires_in: 3600,
            refresh_token: "refresh-2",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (parsed.pathname === "/api/trpc/codingPlans.listSubscriptions")
        return new Response(JSON.stringify(subscriptionsReply), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (parsed.pathname === "/api/trpc/kiloPass.getState")
        return new Response(JSON.stringify(passReply), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      return new Response("not found", { status: 404 });
    }) as typeof fetch;
    const probe = createKiloQuotaProbe({ home: "/nonexistent", fetchImpl: impl });
    const snap = await probe.probe(target("kilo", ["kilo", "acp"], { XDG_DATA_HOME: xdg }));
    expect(snap.status).toBe("ok");
    // 刷新请求之后的 tRPC 调用都带新 token
    expect(authHeaders[0]).toBe("Bearer refresh-1");
    expect(authHeaders.slice(1).every((h) => h === "Bearer new-token")).toBe(true);
  });

  it("falls back to apiKey mode when the account has no plan and no pass", async () => {
    const xdg = xdgHome();
    writeAuthJson(xdg, { type: "api", key: "byok-key" });
    const probe = createKiloQuotaProbe({
      home: "/nonexistent",
      fetchImpl: fakeFetch({
        "/api/trpc/codingPlans.listSubscriptions": {
          status: 200,
          body: { result: { data: { json: [] } } },
        },
        "/api/trpc/kiloPass.getState": { status: 200, body: passReply },
      }).impl,
    });
    const snap = await probe.probe(target("kilo", ["kilo", "acp"], { XDG_DATA_HOME: xdg }));
    expect(snap.status).toBe("ok");
    expect(snap.accountType).toBe("apiKey");
    expect(snap.primary).toBe(null);
  });
});
