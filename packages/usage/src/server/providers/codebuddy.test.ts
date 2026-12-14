import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  codebuddyAccountsOf,
  codebuddyBackend,
  codebuddyBillingHeaders,
  codebuddyConsoleUrl,
  codebuddyQuotaProbe,
  createCodebuddyQuotaProbe,
  isCodebuddyTarget,
  parseCodebuddyQuota,
  readCodebuddyAuth,
  readCodebuddyPackage,
  toEpochSeconds,
} from "./codebuddy.ts";

const NOW = 1_800_000_000_000; // 2027-01-15 左右

/** 实测的 `get-user-resource` 额度包(结构和字段名,数值是示例)。 */
const ACCOUNTS: Array<Record<string, unknown>> = [
  {
    PackageName: "Free Plan Subscription",
    DealName: "deal-1",
    ProductName: "Tencent Cloud AI Code Assistant",
    SubProductName: "CodeBuddy (IDE)",
    CapacityUnit: "credits",
    CycleCapacityRemainPrecise: "95.72",
    CycleCapacityRemain: 95,
    CycleCapacitySize: 100,
    CycleCapacitySizePrecise: "100",
    CycleCapacityUsed: 4,
    CycleEndTime: "2027-12-31 23:59:59",
    DeductionEndTime: 4_102_444_800_000,
    ExpiredTime: "",
  },
  {
    PackageName: "Bonus Pack",
    ProductName: "Tencent Cloud AI Code Assistant",
    SubProductName: "CodeBuddy (IDE)",
    CapacityUnit: "credit",
    CycleCapacityRemainPrecise: "30",
    CycleCapacitySizePrecise: "30",
    CycleCapacityUsed: 0,
    CycleEndTime: "2027-02-02 05:48:31",
  },
  {
    // 已过期的包排在最后,label 带标记
    PackageName: "Expired Pack",
    CapacityUnit: "credit",
    CycleCapacityRemainPrecise: "0",
    CycleCapacitySizePrecise: "50",
    CycleCapacityUsed: 50,
    CycleEndTime: "2020-01-01 00:00:00",
  },
];

const ENVELOPE = { code: 0, msg: "OK", data: { Response: { Data: { Accounts: ACCOUNTS } } } };

/** 写一个明文 token 的登录态文件;返回 auth 目录。 */
function authDirWith(file: Record<string, unknown>, dir?: string): string {
  const root = dir ?? mkdtempSync(path.join(os.tmpdir(), "zulv-codebuddy-quota-"));
  const authDir = path.join(root, "auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(path.join(authDir, "account.info"), JSON.stringify(file));
  return authDir;
}

const PLAIN_AUTH_FILE = {
  account: { uid: "uid-1", nickname: "me@example.com" },
  auth: { accessToken: "token-abc", domain: "www.codebuddy.cn", expiresAt: 0 },
};

describe("isCodebuddyTarget", () => {
  it("matches by provider id, binary name and launcher package", () => {
    expect(isCodebuddyTarget({ agentId: "a", provider: "codebuddy-code", command: ["x"] })).toBe(
      true,
    );
    expect(isCodebuddyTarget({ agentId: "a", provider: "command", command: ["codebuddy"] })).toBe(
      true,
    );
    expect(
      isCodebuddyTarget({
        agentId: "a",
        provider: "command",
        command: ["/Users/me/.zulv/tools/registry-codebuddy-code/2.190.0/codebuddy", "--acp"],
      }),
    ).toBe(true);
    expect(
      isCodebuddyTarget({
        agentId: "a",
        provider: "codebuddy-code",
        command: ["npx", "@tencent-ai/codebuddy-code@2.190.0", "--acp"],
      }),
    ).toBe(true);
    expect(
      isCodebuddyTarget({ agentId: "a", provider: "command", command: ["npx", "@other/pkg"] }),
    ).toBe(false);
    expect(isCodebuddyTarget({ agentId: "kiro", provider: "kiro", command: ["kiro-cli"] })).toBe(
      false,
    );
  });
});

describe("codebuddyBackend / codebuddyConsoleUrl", () => {
  it("sends international accounts to workbuddy.ai and CN accounts to copilot.tencent.com", () => {
    expect(codebuddyBackend("www.codebuddy.cn")).toBe("https://copilot.tencent.com");
    expect(codebuddyBackend("www.codebuddy.ai")).toBe("https://www.workbuddy.ai");
    expect(codebuddyBackend("workbuddy.ai")).toBe("https://www.workbuddy.ai");
    expect(codebuddyConsoleUrl("www.codebuddy.cn")).toBe("https://www.codebuddy.cn/profile/usage");
    expect(codebuddyConsoleUrl("www.codebuddy.ai")).toBe("https://www.workbuddy.ai/profile/usage");
  });
});

describe("codebuddyBillingHeaders", () => {
  it("builds the CLI fingerprint headers", () => {
    const headers = codebuddyBillingHeaders({
      accessToken: "token-abc",
      uid: "uid-1",
      nickname: null,
      domain: "www.codebuddy.cn",
    });
    expect(headers.Authorization).toBe("Bearer token-abc");
    expect(headers["X-User-Id"]).toBe("uid-1");
    expect(headers["X-Product"]).toBe("SaaS");
    expect(headers.Origin).toBe("https://copilot.tencent.com");
  });
});

describe("toEpochSeconds", () => {
  it("accepts ms/s timestamps, date strings and treats 9999 as never", () => {
    expect(toEpochSeconds(4_102_444_800_000)).toBe(4_102_444_800);
    expect(toEpochSeconds(1_800_000_000)).toBe(1_800_000_000);
    expect(toEpochSeconds("1800000000000")).toBe(1_800_000_000);
    expect(toEpochSeconds("2027-12-31 23:59:59")).toBeGreaterThan(0);
    expect(toEpochSeconds("9999-12-31 23:59:59")).toBe(0);
    expect(toEpochSeconds("")).toBe(0);
    expect(toEpochSeconds(null)).toBe(0);
  });
});

describe("readCodebuddyAuth", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("reads a plaintext token, newest file first", () => {
    const dir = authDirWith(PLAIN_AUTH_FILE);
    dirs.push(path.dirname(dir));
    const read = readCodebuddyAuth([dir]);
    expect(read).toEqual({
      ok: true,
      auth: {
        accessToken: "token-abc",
        uid: "uid-1",
        nickname: "me@example.com",
        domain: "www.codebuddy.cn",
      },
    });
  });

  it("skips encrypted envelopes and reports them", () => {
    const dir = authDirWith({
      account: { uid: "uid-1", nickname: { $wbEncrypted: 1, envelope: "x" } },
      auth: { accessToken: { $wbEncrypted: 1, envelope: "y" }, domain: "workbuddy.ai" },
    });
    dirs.push(path.dirname(dir));
    const read = readCodebuddyAuth([dir]);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toContain("加密");
  });

  it("reports missing login state", () => {
    const read = readCodebuddyAuth([path.join(os.tmpdir(), "zulv-no-such-auth-dir")]);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.reason).toContain("/login");
  });
});

describe("readCodebuddyPackage / codebuddyAccountsOf", () => {
  it("maps the real account fields, preferring the precise values", () => {
    const pkg = readCodebuddyPackage(ACCOUNTS[0]!, Math.floor(NOW / 1000));
    expect(pkg).toMatchObject({
      name: "Free Plan Subscription",
      unit: "credits",
      remaining: 95.72,
      used: 4,
      size: 100,
      expired: false,
    });
    expect(pkg.expireAt).toBeGreaterThan(0);
    const expired = readCodebuddyPackage(ACCOUNTS[2]!, Math.floor(NOW / 1000));
    expect(expired.expired).toBe(true);
  });

  it("unwraps the envelope accounts", () => {
    expect(codebuddyAccountsOf(ENVELOPE)).toHaveLength(3);
    expect(codebuddyAccountsOf({ code: 0, data: { Accounts: ACCOUNTS.slice(0, 1) } })).toHaveLength(
      1,
    );
    expect(codebuddyAccountsOf(null)).toHaveLength(0);
  });
});

describe("parseCodebuddyQuota", () => {
  it("sums active packages into credits and maps each package to a window", () => {
    const packages = ACCOUNTS.map((row) => readCodebuddyPackage(row, Math.floor(NOW / 1000)));
    const quota = parseCodebuddyQuota(
      "codebuddy-code",
      "codebuddy-code",
      { packages, nickname: "me@example.com", domain: "www.codebuddy.ai" },
      NOW,
    );
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "subscription",
      primary: null,
      secondary: null,
      planType: "Tencent Cloud AI Code Assistant CodeBuddy (IDE)",
      credits: { hasCredits: true, unlimited: false, balance: "125.72 credits" },
      workspace: { name: "me@example.com", url: "https://www.workbuddy.ai/profile/usage" },
    });
    expect(quota.extra).toHaveLength(3);
    // 未过期的在前(到期从近到远),过期包带标记
    expect(quota.extra?.[0]).toMatchObject({ label: "Bonus Pack", used: 0, limit: 30 });
    expect(quota.extra?.[1]).toMatchObject({
      label: "Free Plan Subscription",
      used: 4,
      limit: 100,
      usedPercent: 4,
    });
    expect(quota.extra?.[1]?.resetsAt).toBeGreaterThan(0);
    expect(quota.extra?.[2]?.label).toContain("已过期");
  });
});

describe("createCodebuddyQuotaProbe", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const target = {
    agentId: "codebuddy-code",
    provider: "codebuddy-code",
    command: ["codebuddy", "--acp"],
  };

  interface CapturedRequest {
    readonly url: string;
    readonly init: RequestInit;
  }

  const fakeFetch = (
    handler: (url: string, init: RequestInit) => { status: number; body: unknown },
  ) => {
    const captured: CapturedRequest[] = [];
    const impl = (async (url: unknown, init?: unknown) => {
      captured.push({ url: String(url), init: (init ?? {}) as RequestInit });
      const { status, body } = handler(String(url), (init ?? {}) as RequestInit);
      return {
        status,
        text: async () => JSON.stringify(body),
      } as Response;
    }) as unknown as typeof fetch;
    return { impl, captured };
  };

  it("has the codebuddy id and matches codebuddy targets", () => {
    expect(codebuddyQuotaProbe.id).toBe("codebuddy");
    expect(codebuddyQuotaProbe.matches(target)).toBe(true);
    expect(
      codebuddyQuotaProbe.matches({ agentId: "kiro", provider: "kiro", command: ["kiro-cli"] }),
    ).toBe(false);
  });

  it("reads the login state, asks the billing API and parses the packages", async () => {
    const authDir = authDirWith(PLAIN_AUTH_FILE);
    dirs.push(path.dirname(authDir));
    const { impl, captured } = fakeFetch(() => ({ status: 200, body: ENVELOPE }));
    const probe = createCodebuddyQuotaProbe({ fetchImpl: impl, authDirs: [authDir] });
    const quota = await probe.probe(target);
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "subscription",
      credits: { hasCredits: true, balance: "125.72 credits" },
      workspace: { name: "me@example.com", url: "https://www.codebuddy.cn/profile/usage" },
    });
    expect(quota.extra).toHaveLength(3);
    // 只读 POST(额度 + 签到状态),带 CLI 指纹头,打到账号域对应的网关
    expect(captured.map((item) => item.url).sort()).toEqual([
      "https://copilot.tencent.com/v2/billing/meter/checkin-activity-status",
      "https://copilot.tencent.com/v2/billing/meter/get-user-resource",
    ]);
    const request = captured.find((item) => item.url.endsWith("/get-user-resource"));
    if (request === undefined) throw new Error("no request captured");
    expect(request.url).toBe("https://copilot.tencent.com/v2/billing/meter/get-user-resource");
    expect(request.init.method).toBe("POST");
    const headers = request.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer token-abc");
    expect(headers["X-User-Id"]).toBe("uid-1");
  });

  it("uses the workbuddy.ai gateway for international domains", async () => {
    const authDir = authDirWith({
      account: { uid: "uid-9", nickname: "intl@example.com" },
      auth: { accessToken: "token-intl", domain: "www.codebuddy.ai" },
    });
    dirs.push(path.dirname(authDir));
    const { impl, captured } = fakeFetch(() => ({ status: 200, body: ENVELOPE }));
    const probe = createCodebuddyQuotaProbe({ fetchImpl: impl, authDirs: [authDir] });
    const quota = await probe.probe(target);
    expect(quota.status).toBe("ok");
    expect(captured.map((item) => item.url)).toContain(
      "https://www.workbuddy.ai/v2/billing/meter/get-user-resource",
    );
    expect(quota.workspace?.url).toBe("https://www.workbuddy.ai/profile/usage");
  });

  it("maps 401/403 and auth-like envelope messages to unauthenticated", async () => {
    const authDir = authDirWith(PLAIN_AUTH_FILE);
    dirs.push(path.dirname(authDir));
    const forbidden = fakeFetch(() => ({ status: 403, body: "<html>" }));
    const probe1 = createCodebuddyQuotaProbe({ fetchImpl: forbidden.impl, authDirs: [authDir] });
    expect((await probe1.probe(target)).status).toBe("unauthenticated");

    const authMsg = fakeFetch(() => ({
      status: 200,
      body: { code: 40100, msg: "token expired, please login again" },
    }));
    const probe2 = createCodebuddyQuotaProbe({ fetchImpl: authMsg.impl, authDirs: [authDir] });
    expect((await probe2.probe(target)).status).toBe("unauthenticated");
  });

  it("reports missing login state as unauthenticated without any request", async () => {
    const missing = path.join(os.tmpdir(), "zulv-codebuddy-no-auth");
    const { impl, captured } = fakeFetch(() => ({ status: 200, body: ENVELOPE }));
    const probe = createCodebuddyQuotaProbe({ fetchImpl: impl, authDirs: [missing] });
    const quota = await probe.probe(target);
    expect(quota.status).toBe("unauthenticated");
    expect(captured).toHaveLength(0);
  });

  it("reports HTTP and envelope failures as errors", async () => {
    const authDir = authDirWith(PLAIN_AUTH_FILE);
    dirs.push(path.dirname(authDir));
    const server = fakeFetch(() => ({ status: 500, body: "oops" }));
    const probe1 = createCodebuddyQuotaProbe({ fetchImpl: server.impl, authDirs: [authDir] });
    const quota1 = await probe1.probe(target);
    expect(quota1.status).toBe("error");
    expect(quota1.message).toContain("500");

    const badCode = fakeFetch(() => ({ status: 200, body: { code: 5001, msg: "rate limited" } }));
    const probe2 = createCodebuddyQuotaProbe({ fetchImpl: badCode.impl, authDirs: [authDir] });
    const quota2 = await probe2.probe(target);
    expect(quota2.status).toBe("error");
    expect(quota2.message).toContain("rate limited");
  });

  describe("daily check-in", () => {
    const STATUS = (patch: Record<string, unknown> = {}) => ({
      code: 0,
      msg: "OK",
      data: {
        active: true,
        today_checked_in: false,
        streak_days: 3,
        daily_credit: 100,
        today_credit: 0,
        ...patch,
      },
    });
    const route =
      (status: unknown, claim: { status: number; body: unknown } = { status: 200, body: null }) =>
      (url: string) =>
        url.endsWith("/checkin-activity-status")
          ? { status: 200, body: status }
          : url.endsWith("/daily-checkin")
            ? claim
            : { status: 200, body: ENVELOPE };
    const setup = (handler: ReturnType<typeof route>) => {
      const authDir = authDirWith(PLAIN_AUTH_FILE);
      dirs.push(path.dirname(authDir));
      const fake = fakeFetch(handler);
      return {
        ...fake,
        probe: createCodebuddyQuotaProbe({ fetchImpl: fake.impl, authDirs: [authDir] }),
      };
    };
    const claimed = (captured: Array<{ url: string }>) =>
      captured.filter((item) => item.url.endsWith("/daily-checkin"));

    it("shows the status in the snapshot when the activity is on", async () => {
      const { probe } = setup(route(STATUS({ today_checked_in: true, today_credit: 100 })));
      expect((await probe.probe(target)).checkin).toEqual({
        checkedInToday: true,
        streakDays: 3,
        dailyCredit: 100,
        todayCredit: 100,
      });
    });

    it("has no check-in when the activity is off, and never claims while probing", async () => {
      const { probe, captured } = setup(route(STATUS({ active: false })));
      const quota = await probe.probe(target);
      expect(quota.status).toBe("ok");
      expect(quota.checkin).toBeUndefined();
      expect(claimed(captured)).toHaveLength(0);
    });

    it("keeps the quota when the status request fails", async () => {
      const { probe } = setup((url) =>
        url.endsWith("/checkin-activity-status")
          ? { status: 500, body: "oops" }
          : { status: 200, body: ENVELOPE },
      );
      const quota = await probe.probe(target);
      expect(quota.status).toBe("ok");
      expect(quota.checkin).toBeUndefined();
    });

    it("claims when not checked in yet and reads the credit", async () => {
      const { probe, captured } = setup(
        route(STATUS(), { status: 200, body: { code: 0, data: { credit: 100 } } }),
      );
      expect(await probe.checkin?.(target)).toEqual({ outcome: "claimed", credit: 100 });
      expect(claimed(captured)).toHaveLength(1);
    });

    it("does not send the claim when today is already checked in", async () => {
      const { probe, captured } = setup(route(STATUS({ today_checked_in: true })));
      expect(await probe.checkin?.(target)).toEqual({ outcome: "already", credit: 0 });
      expect(claimed(captured)).toHaveLength(0);
    });

    it("treats the already-checked-in business code and an empty body as already", async () => {
      const code = setup(
        route(STATUS(), { status: 400, body: { code: 10001, msg: "今天已签到,请明天再来" } }),
      );
      expect(await code.probe.checkin?.(target)).toEqual({ outcome: "already", credit: 0 });
      const empty = setup(route(STATUS(), { status: 200, body: null }));
      expect(await empty.probe.checkin?.(target)).toEqual({ outcome: "already", credit: 0 });
    });

    it("rejects when the activity is off, the claim is still processing, or it fails", async () => {
      const off = setup(route(STATUS({ active: false })));
      await expect(off.probe.checkin?.(target)).rejects.toThrow("签到活动未开启");
      expect(claimed(off.captured)).toHaveLength(0);
      const busy = setup(route(STATUS(), { status: 429, body: { code: 10001, msg: "busy" } }));
      await expect(busy.probe.checkin?.(target)).rejects.toThrow("处理");
      const failed = setup(route(STATUS(), { status: 200, body: { code: 5001, msg: "boom" } }));
      await expect(failed.probe.checkin?.(target)).rejects.toThrow("boom");
    });

    it("rejects without a login state or with an expired token", async () => {
      const missing = createCodebuddyQuotaProbe({
        fetchImpl: fakeFetch(route(STATUS())).impl,
        authDirs: [path.join(os.tmpdir(), "zulv-codebuddy-no-auth")],
      });
      await expect(missing.checkin?.(target)).rejects.toThrow("登录态");
      const expired = setup(() => ({ status: 401, body: "no" }));
      await expect(expired.probe.checkin?.(target)).rejects.toThrow("登录态已失效");
    });
  });
});
