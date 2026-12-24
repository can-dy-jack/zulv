import { createCipheriv } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  createQoderQuotaProbe,
  decryptQoderCredential,
  isQoderTarget,
  normalizeQoderUsage,
  parseQoderQuota,
  qoderRegionOf,
  qoderTokenOf,
  tokenFromAuthJson,
  type NormalizedQoderUsage,
} from "./qoder.ts";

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

/** 临时 HOME,可以放 `~/.qoder/.auth` 和/或 `~/.qoder-cn/.auth`(旧的 JSON 文件)。 */
function homeWithAuth(globalAuth: string | null, cnAuth: string | null): string {
  const home = mkdtempSync(join(tmpdir(), "zulv-qoder-quota-"));
  if (globalAuth !== null) {
    mkdirSync(join(home, ".qoder"), { recursive: true });
    writeFileSync(join(home, ".qoder", ".auth"), globalAuth);
  }
  if (cnAuth !== null) {
    mkdirSync(join(home, ".qoder-cn"), { recursive: true });
    writeFileSync(join(home, ".qoder-cn", ".auth"), cnAuth);
  }
  return home;
}

const ENCRYPTED_KEY = "0123456789abcdef";
// Qoder CLI 1.2.4 的 credential_storage_encrypt 用 key "0123456789abcdef" 加密
// {"access_token":"dt-test"} 的固定输出。
const ENCRYPTED_USER = "gzF4jY4dor66EmQzm+U5tcn6FD0dKfjTI7Em0QiMv/c=";

/** 临时 HOME,使用 Qoder CLI 1.2.4 的 `.auth/` 目录登录态。 */
function homeWithEncryptedAuth(globalToken: string | null, cnToken: string | null): string {
  const home = mkdtempSync(join(tmpdir(), "zulv-qoder-quota-"));
  for (const [dirName, token] of [
    [".qoder", globalToken],
    [".qoder-cn", cnToken],
  ] as const) {
    if (token === null) continue;
    const authDir = join(home, dirName, ".auth");
    mkdirSync(authDir, { recursive: true });
    writeFileSync(join(authDir, "machine_id"), `${ENCRYPTED_KEY}-machine-id\n`);
    writeFileSync(
      join(authDir, "user"),
      token === "dt-test" ? ENCRYPTED_USER : encryptForTest(token),
    );
  }
  return home;
}

/** 按 Qoder 1.2.4 的格式加密测试凭据(测试里生成非固定 token 用)。 */
function encryptForTest(token: string): string {
  const key = Buffer.from(ENCRYPTED_KEY, "utf8");
  const cipher = createCipheriv("aes-128-cbc", key, key);
  return Buffer.concat([
    cipher.update(JSON.stringify({ access_token: token }), "utf8"),
    cipher.final(),
  ]).toString("base64");
}

/** 简单按 URL 分发的假 fetch。 */
function fakeFetch(
  routes: ReadonlyArray<{
    readonly match: string;
    readonly status: number;
    readonly body: unknown;
  }>,
): typeof fetch {
  return (async (input: unknown, init?: { method?: string; body?: string }) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const route = routes.find((item) => url.includes(item.match));
    if (route === undefined) {
      return new Response(JSON.stringify({ error: `no route for ${method} ${url}` }), {
        status: 404,
      });
    }
    lastRequest = { url, method, body: init?.body ?? null };
    return new Response(JSON.stringify(route.body), { status: route.status });
  }) as typeof fetch;
}

let lastRequest: { url: string; method: string; body: string | null } | null = null;

/** 国际版 `/api/v2/quota/usage` 的实测结构。 */
const GLOBAL_USAGE = {
  userType: "personal_pro",
  totalUsagePercentage: 0.15,
  expiresAt: 1_800_000_000_000,
  userQuota: { total: 2000, used: 300, remaining: 1700, unit: "credits" },
  addOnQuota: {
    total: 2200,
    used: 318,
    remaining: 1882,
    percentage: 0.15,
    unit: "credits",
    detailUrl: "https://qoder.com/account/usage",
  },
};

/** 国内版 `/sash/api/v2/me/usage` 的实测结构。 */
const CN_USAGE = {
  qoderUsage: {
    usageType: "pro",
    isQuotaExceeded: false,
    totalUsagePercentage: 0.42,
    userQuota: {
      total: 5000,
      used: 2100,
      remaining: 2900,
      percentage: 0.42,
      unit: "credits",
      expiresAt: 1_800_000_000_000,
    },
    addOnQuota: {
      total: 100,
      used: 100,
      remaining: 0,
      percentage: 1,
      unit: "credits",
      expiresAt: 1_790_000_000_000,
    },
    orgResourcePackage: null,
    dedicatedResourcePackages: [
      {
        name: "签到赠送包",
        total: 500,
        used: 50,
        remaining: 450,
        percentage: 0.1,
        unit: "credits",
        expiresAt: 1_795_000_000_000,
      },
    ],
  },
};

describe("isQoderTarget", () => {
  it("matches the registry id, the qodercli/qoderclicn bins and npx launchers, and nothing else", () => {
    expect(isQoderTarget(target("qoder", ["qodercli", "--acp"]))).toBe(true);
    expect(
      isQoderTarget(target("qoder", ["/tools/registry-qoder/1.0/node_modules/.bin/qodercli"])),
    ).toBe(true);
    expect(isQoderTarget(target("x", ["qodercli", "--acp"]))).toBe(true);
    expect(isQoderTarget(target("x", ["qoderclicn", "--acp"]))).toBe(true);
    expect(isQoderTarget(target("x", ["qoder-cn"]))).toBe(true);
    expect(isQoderTarget(target("x", ["npx", "-y", "@qoder-ai/qodercli@1.2.3", "--acp"]))).toBe(
      true,
    );
    expect(isQoderTarget(target("x", ["npx", "@qodercn-ai/qoderclicn"]))).toBe(true);
    expect(isQoderTarget(target("x", ["node", "/opt/qodercli/dist/index.js"]))).toBe(true);
    expect(isQoderTarget(target("codex", ["codex"]))).toBe(false);
    expect(isQoderTarget(target("x", ["kimi"]))).toBe(false);
    expect(isQoderTarget(target("x", ["npx", "@moonshot-ai/kimi-code"]))).toBe(false);
    expect(isQoderTarget(target("x", []))).toBe(false);
  });
});

describe("tokenFromAuthJson", () => {
  it("reads the token from common field names and falls back to any prefixed string", () => {
    expect(tokenFromAuthJson(JSON.stringify({ accessToken: "dt-abc" }))).toEqual({
      token: "dt-abc",
      kind: "dt",
    });
    expect(tokenFromAuthJson(JSON.stringify({ access_token: "jt-xyz" }))).toEqual({
      token: "jt-xyz",
      kind: "jt",
    });
    expect(tokenFromAuthJson(JSON.stringify({ other: { nested: "pt-secret" } }))).toEqual({
      token: "pt-secret",
      kind: "pt",
    });
    expect(tokenFromAuthJson("not json")).toBeNull();
    expect(tokenFromAuthJson(JSON.stringify({ accessToken: "sk-plain" }))).toBeNull();
    expect(tokenFromAuthJson(JSON.stringify([1, 2]))).toBeNull();
  });
});

describe("decryptQoderCredential", () => {
  it("decrypts Qoder 1.2.4 `.auth/user` with machine_id.slice(0, 16) as key and IV", () => {
    expect(decryptQoderCredential(ENCRYPTED_USER, `${ENCRYPTED_KEY}-machine-id`)).toBe(
      '{"access_token":"dt-test"}',
    );
    expect(decryptQoderCredential(ENCRYPTED_USER, "short")).toBeNull();
    expect(decryptQoderCredential("not-base64", ENCRYPTED_KEY)).toBeNull();
    expect(decryptQoderCredential(ENCRYPTED_USER, "fedcba9876543210")).toBeNull();
  });
});

describe("qoderRegionOf / qoderTokenOf", () => {
  it("picks cn when the command says cn, otherwise global unless only the cn auth file exists", () => {
    const home = homeWithAuth('{"accessToken":"dt-g"}', '{"accessToken":"dt-c"}');
    const env = {};
    expect(qoderRegionOf(target("qoder", ["qoderclicn", "--acp"]), env, home)).toBe("cn");
    expect(qoderRegionOf(target("qoder-cn", ["qodercli"]), env, home)).toBe("cn");
    expect(qoderRegionOf(target("qoder", ["qodercli", "--acp"]), env, home)).toBe("global");
    const cnOnly = homeWithAuth(null, '{"accessToken":"dt-c"}');
    expect(qoderRegionOf(target("custom-id", ["some-wrapper", "qodercli"]), env, cnOnly)).toBe(
      "cn",
    );
    const none = homeWithAuth(null, null);
    expect(qoderRegionOf(target("qoder", ["qodercli"]), env, none)).toBe("global");
  });

  it("reads Qoder 1.2.4 encrypted .auth/ directory logins and uses them for region detection", () => {
    const home = homeWithEncryptedAuth("dt-test", "dt-cn-test");
    expect(qoderTokenOf("global", {}, home)).toEqual({ token: "dt-test", kind: "dt" });
    expect(qoderTokenOf("cn", {}, home)).toEqual({ token: "dt-cn-test", kind: "dt" });
    expect(qoderRegionOf(target("qoder", ["qodercli", "--acp"]), {}, home)).toBe("global");
    const cnOnly = homeWithEncryptedAuth(null, "dt-cn-test");
    expect(qoderRegionOf(target("custom-id", ["some-wrapper"]), {}, cnOnly)).toBe("cn");
  });

  it("reads the auth file per region and the PAT env var only for global", () => {
    const home = homeWithAuth('{"accessToken":"dt-g"}', '{"accessToken":"dt-c"}');
    expect(qoderTokenOf("global", {}, home)).toEqual({ token: "dt-g", kind: "dt" });
    expect(qoderTokenOf("cn", {}, home)).toEqual({ token: "dt-c", kind: "dt" });
    const empty = homeWithAuth(null, null);
    expect(qoderTokenOf("global", { QODER_PERSONAL_ACCESS_TOKEN: "pt-pat" }, empty)).toEqual({
      token: "pt-pat",
      kind: "pt",
    });
    expect(qoderTokenOf("cn", { QODER_PERSONAL_ACCESS_TOKEN: "pt-pat" }, empty)).toBeNull();
    expect(qoderTokenOf("global", {}, empty)).toBeNull();
  });
});

describe("normalizeQoderUsage", () => {
  it("normalizes the global response with userQuota first and addOnQuota second", () => {
    const usage = normalizeQoderUsage("global", GLOBAL_USAGE);
    expect(usage).not.toBeNull();
    expect(usage!.planType).toBe("personal_pro");
    expect(usage!.pools.map((pool) => pool.total)).toEqual([2000, 2200]);
    expect(usage!.planExpiresAt).toBe(1_800_000_000);
    expect(usage!.isQuotaExceeded).toBe(false);
    expect(
      normalizeQoderUsage("global", { ...GLOBAL_USAGE, isQuotaExceeded: true })!.isQuotaExceeded,
    ).toBe(true);
  });

  it("normalizes the cn response including dedicated resource packages", () => {
    const usage = normalizeQoderUsage("cn", CN_USAGE);
    expect(usage).not.toBeNull();
    expect(usage!.planType).toBe("pro");
    expect(usage!.pools).toHaveLength(3);
    expect(usage!.pools[2]!.name).toBe("签到赠送包");
    expect(usage!.isQuotaExceeded).toBe(false);
    expect(normalizeQoderUsage("cn", { displayMode: "enterprise" })).toBeNull();
    expect(normalizeQoderUsage("global", null)).toBeNull();
  });
});

describe("parseQoderQuota", () => {
  const checkedAt = 1_700_000_000_000;

  it("maps the plan pool to the primary window and add-ons to secondary/extra, with a credits total", () => {
    const usage = normalizeQoderUsage("global", GLOBAL_USAGE)!;
    const snapshot = parseQoderQuota("qoder", "qoder", usage, checkedAt);
    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("subscription");
    expect(snapshot.planType).toBe("personal_pro");
    expect(snapshot.primary).toMatchObject({
      id: "qoderPlan",
      usedPercent: 15,
      used: 300,
      limit: 2000,
      resetsAt: 1_800_000_000,
      windowDurationMins: null,
    });
    expect(snapshot.secondary).toMatchObject({ id: "qoderAddon", used: 318, limit: 2200 });
    expect(snapshot.credits).toEqual({
      hasCredits: true,
      unlimited: false,
      balance: "3582 credits",
      kind: "credits",
    });
    expect(snapshot.workspace?.url).toBe("https://qoder.com/account/usage");
  });

  it("marks the plan window limited when the quota is exhausted", () => {
    const exhausted: NormalizedQoderUsage = {
      region: "cn",
      planType: "pro",
      pools: [
        {
          name: null,
          total: 100,
          used: 100,
          remaining: 0,
          percentage: 1,
          expiresAt: 1_800_000_000,
          unit: "credits",
          detailUrl: null,
        },
      ],
      planExpiresAt: null,
      isQuotaExceeded: true,
      totalUsagePercentage: 1,
    };
    const snapshot = parseQoderQuota("a", "qoder", exhausted, checkedAt);
    expect(snapshot.primary?.limited).toBe(true);
    expect(snapshot.credits?.hasCredits).toBe(false);
    expect(snapshot.workspace?.url).toBe("https://qoder.com.cn/account/usage");
  });

  it("reports unsupported when no pools were reported", () => {
    const snapshot = parseQoderQuota(
      "a",
      "qoder",
      {
        region: "global",
        planType: null,
        pools: [],
        planExpiresAt: null,
        isQuotaExceeded: false,
        totalUsagePercentage: null,
      },
      checkedAt,
    );
    expect(snapshot.status).toBe("unsupported");
  });
});

describe("createQoderQuotaProbe", () => {
  it("probes the global usage API with the stored dt- token", async () => {
    const home = homeWithAuth('{"accessToken":"dt-g"}', null);
    const probe = createQoderQuotaProbe({
      home,
      fetchImpl: fakeFetch([{ match: "/api/v2/quota/usage", status: 200, body: GLOBAL_USAGE }]),
    });
    const snapshot = await probe.probe(target("qoder", ["qodercli", "--acp"]));
    expect(snapshot.status).toBe("ok");
    expect(snapshot.primary?.id).toBe("qoderPlan");
    expect(lastRequest?.url).toBe("https://openapi.qoder.sh/api/v2/quota/usage");
    expect(lastRequest?.method).toBe("GET");
  });

  it("probes the global usage API with the Qoder 1.2.4 encrypted login", async () => {
    const home = homeWithEncryptedAuth("dt-test", null);
    const probe = createQoderQuotaProbe({
      home,
      fetchImpl: fakeFetch([{ match: "/api/v2/quota/usage", status: 200, body: GLOBAL_USAGE }]),
    });
    const snapshot = await probe.probe(target("qoder", ["qodercli", "--acp"]));
    expect(snapshot.status).toBe("ok");
    expect(snapshot.primary?.id).toBe("qoderPlan");
    expect(lastRequest?.url).toBe("https://openapi.qoder.sh/api/v2/quota/usage");
  });

  it("exchanges a pt- PAT for a job token before asking the global API", async () => {
    const home = homeWithAuth(null, null);
    const probe = createQoderQuotaProbe({
      home,
      fetchImpl: fakeFetch([
        {
          match: "/api/v1/jobToken/exchange",
          status: 200,
          body: { token: "jt-new", refreshToken: "jrt-new", expiresIn: 86400 },
        },
        { match: "/api/v2/quota/usage", status: 200, body: GLOBAL_USAGE },
      ]),
    });
    const snapshot = await probe.probe(
      target("qoder", ["qodercli"], { QODER_PERSONAL_ACCESS_TOKEN: "pt-pat" }),
    );
    expect(snapshot.status).toBe("ok");
    expect(lastRequest?.url).toBe("https://openapi.qoder.sh/api/v2/quota/usage");
  });

  it("probes the cn sash API when the command is qoderclicn", async () => {
    const home = homeWithAuth('{"accessToken":"dt-g"}', '{"accessToken":"dt-c"}');
    const probe = createQoderQuotaProbe({
      home,
      fetchImpl: fakeFetch([{ match: "/sash/api/v2/me/usage", status: 200, body: CN_USAGE }]),
    });
    const snapshot = await probe.probe(target("qoder-cn", ["qoderclicn", "--acp"]));
    expect(snapshot.status).toBe("ok");
    expect(snapshot.primary?.id).toBe("qoderPlan");
    expect(snapshot.extra).toHaveLength(1);
    expect(snapshot.extra?.[0]?.label).toBe("签到赠送包");
    expect(snapshot.credits?.balance).toBe("3350 credits");
    expect(lastRequest?.url).toBe("https://openapi.qoder.com.cn/sash/api/v2/me/usage");
  });

  it("reports unauthenticated without credentials and when the API rejects the token", async () => {
    const empty = homeWithAuth(null, null);
    const probe = createQoderQuotaProbe({ home: empty, fetchImpl: fakeFetch([]) });
    const missing = await probe.probe(target("qoder", ["qodercli"]));
    expect(missing.status).toBe("unauthenticated");
    expect(missing.message).toContain("qodercli login");

    const home = homeWithAuth('{"accessToken":"dt-bad"}', null);
    const rejected = createQoderQuotaProbe({
      home,
      fetchImpl: fakeFetch([
        { match: "/api/v2/quota/usage", status: 401, body: { message: "token expired" } },
      ]),
    });
    const snapshot = await rejected.probe(target("qoder", ["qodercli"]));
    expect(snapshot.status).toBe("unauthenticated");
  });

  it("reports error on HTTP failures and aborted probes", async () => {
    const home = homeWithAuth('{"accessToken":"dt-g"}', null);
    const probe = createQoderQuotaProbe({
      home,
      fetchImpl: fakeFetch([
        { match: "/api/v2/quota/usage", status: 500, body: { message: "boom" } },
      ]),
    });
    const snapshot = await probe.probe(target("qoder", ["qodercli"]));
    expect(snapshot.status).toBe("error");
    expect(snapshot.message).toContain("HTTP 500");

    const controller = new AbortController();
    controller.abort();
    const aborted = await probe.probe(target("qoder", ["qodercli"]), controller.signal);
    expect(aborted.status).toBe("error");
    expect(aborted.message).toBe("Quota probe aborted.");
  });
});
