import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createRadiusQuotaProbe, parseRadiusQuota, radiusCredential } from "./radius.ts";

// 响应形状照 Radius 的 OpenAPI 1.0.0(`/v1/openapi.json`),没有用订阅账号实测
const context = {
  ok: true,
  actor: { principal_id: "me", principal_kind: "user" },
  organization: { id: "org_1", name: "Acme" },
};
const membership = {
  ok: true,
  currency: "USD",
  plan_overflow_enabled: true,
  tiers: [{ id: "pro", label: "Pro" }],
  membership: { current_period_end: "2027-02-01T00:00:00Z" },
  seats: [
    { principal_id: "other", tier: "max", allowance: 195, used: 195 },
    { principal_id: "me", tier: "pro", allowance: 35, used: 7 },
  ],
};
const balance = { ok: true, balance: { available: 12.5 } };
const target = { agentId: "pi", provider: "pi", command: ["pi"] };

function homeWithAuth(radius: unknown): string {
  const home = mkdtempSync(join(tmpdir(), "zulv-radius-quota-"));
  mkdirSync(join(home, ".pi", "agent"), { recursive: true });
  writeFileSync(join(home, ".pi", "agent", "auth.json"), JSON.stringify({ radius }));
  return home;
}

describe("parseRadiusQuota", () => {
  it("reports the caller's own seat and the organization balance", () => {
    const quota = parseRadiusQuota(target, { context, membership, balance }, 1);
    expect(quota).toMatchObject({
      status: "ok",
      accountType: "subscription",
      planType: "Radius Pro",
      primary: {
        id: "monthly",
        usedPercent: 20,
        used: 7,
        limit: 35,
        unit: "usd",
        resetsAt: Date.parse("2027-02-01T00:00:00Z") / 1000,
      },
      credits: { balance: "$12.50", kind: "money" },
      workspace: { name: "Acme" },
    });
  });

  it("hides the balance when a member cannot fall back to pay-as-you-go", () => {
    const off = { ...membership, plan_overflow_enabled: false };
    expect(parseRadiusQuota(target, { context, membership: off, balance }, 1).credits).toBeNull();
  });

  it("shows only the balance without a membership seat", () => {
    const none = { ...membership, seats: [], plan_overflow_enabled: false };
    expect(parseRadiusQuota(target, { context, membership: none, balance }, 1)).toMatchObject({
      status: "ok",
      planType: "Radius",
      primary: null,
      credits: { balance: "$12.50" },
    });
  });
});

describe("radiusCredential", () => {
  it("is null when pi has no Radius credential", () => {
    expect(radiusCredential({}, homeWithAuth(undefined))).toBeNull();
  });

  it("does not use an expired or foreign sign-in", () => {
    const expired = homeWithAuth({ type: "oauth", access: "t", expires: 1 });
    expect(radiusCredential({}, expired)?.kind).toBe("unusable");
    const foreign = homeWithAuth({ type: "oauth", access: "t", gateway: "https://other.test" });
    expect(radiusCredential({}, foreign)?.kind).toBe("unusable");
  });

  it("reads the instance's own agent directory and env key references", () => {
    const home = homeWithAuth({ type: "api_key", key: "$MY_KEY" });
    const env = { PI_CODING_AGENT_DIR: join(home, ".pi", "agent"), MY_KEY: "k" };
    expect(radiusCredential(env, "/nonexistent")).toEqual({ kind: "token", token: "k" });
  });
});

describe("radius probe", () => {
  it("matches only pi with a Radius credential and queries the caller's organization", async () => {
    const home = homeWithAuth({ type: "oauth", access: "t", expires: Date.now() + 60_000 });
    const urls: string[] = [];
    const probe = createRadiusQuotaProbe({
      home,
      fetchImpl: (async (input: string) => {
        urls.push(input);
        const body = input.endsWith("/context")
          ? context
          : input.endsWith("/membership")
            ? membership
            : balance;
        return new Response(JSON.stringify(body));
      }) as typeof fetch,
    });
    expect(probe.matches(target)).toBe(true);
    expect(probe.matches({ ...target, provider: "omp" })).toBe(false);
    expect((await probe.probe(target)).status).toBe("ok");
    expect(urls).toEqual([
      "https://radius.pi.dev/v1/context",
      "https://radius.pi.dev/v1/organizations/org_1/billing/membership",
      "https://radius.pi.dev/v1/organizations/org_1/billing/balance",
    ]);
  });
});
