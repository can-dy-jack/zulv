import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  createDeepSeekQuotaProbe,
  deepSeekApiKey,
  expandPath,
  isDeepSeekTarget,
  parseDeepSeekQuota,
} from "./deepseek.ts";

/** 实测的 `GET /user/balance`(充值和赠送分开给,没有窗口)。 */
const balance = {
  is_available: true,
  balance_infos: [
    {
      currency: "CNY",
      total_balance: "110.00",
      granted_balance: "10.00",
      topped_up_balance: "100.00",
    },
  ],
};

const target = (provider: string, command: ReadonlyArray<string>) => ({
  agentId: provider,
  provider,
  command,
});

/** 临时 HOME,里面可以放一份 $DSH_HOME/.credentials.yaml。 */
function homeWithCredentials(lines: ReadonlyArray<string>): string {
  const home = mkdtempSync(join(tmpdir(), "zulv-ds-quota-"));
  mkdirSync(join(home, ".dsh"), { recursive: true });
  writeFileSync(
    join(home, ".dsh", ".credentials.yaml"),
    ["version: 1", "refs:", ...lines].join("\n"),
  );
  return home;
}

describe("isDeepSeekTarget", () => {
  it("matches the preset, the managed bin and npx launchers, and nothing else", () => {
    expect(isDeepSeekTarget(target("deepseek", ["deepseek-acp"]))).toBe(true);
    expect(
      isDeepSeekTarget(
        target("x", ["/Users/me/.zulv/tools/deepseek/0.13.0/node_modules/.bin/deepseek-acp"]),
      ),
    ).toBe(true);
    expect(isDeepSeekTarget(target("x", ["npx", "-y", "deepseek-acp@0.13.0"]))).toBe(true);
    expect(isDeepSeekTarget(target("x", ["node", "/opt/deepseek-acp/lib/bin.js"]))).toBe(true);
    expect(isDeepSeekTarget(target("codex", ["codex-acp"]))).toBe(false);
    expect(isDeepSeekTarget(target("x", ["npx", "-y", "deepagents-acp"]))).toBe(false);
    expect(isDeepSeekTarget(target("x", ["npx", "-y", "@acme/other", "deepseek"]))).toBe(false);
  });
});

describe("expandPath", () => {
  it("expands ~ and ${VAR:-default} against the launch environment", () => {
    expect(expandPath("${DSH_HOME:-~/.dsh}/.credentials.yaml", {}, "/tmp/home")).toBe(
      "/tmp/home/.dsh/.credentials.yaml",
    );
    expect(expandPath("${DSH_HOME}/.credentials.yaml", { DSH_HOME: "/opt/dsh" })).toBe(
      "/opt/dsh/.credentials.yaml",
    );
  });
});

describe("deepSeekApiKey", () => {
  it("prefers the key stored by --setup over the environment (DSH 0.2 order)", () => {
    const home = homeWithCredentials(["  DEEPSEEK_API_KEY: sk-file"]);
    expect(deepSeekApiKey({ DEEPSEEK_API_KEY: "sk-env" }, home)).toBe("sk-file");
  });

  it("falls back to DEEPSEEK_API_KEY, and to nothing when neither is set", () => {
    const home = mkdtempSync(join(tmpdir(), "zulv-ds-quota-"));
    expect(deepSeekApiKey({ DEEPSEEK_API_KEY: "sk-env" }, home)).toBe("sk-env");
    expect(deepSeekApiKey({ DEEPSEEK_API_KEY: "  " }, home)).toBeNull();
    expect(deepSeekApiKey({}, home)).toBeNull();
    // 文件里只有别的 key
    const other = homeWithCredentials(["  OPENROUTER_API_KEY: sk-other"]);
    expect(deepSeekApiKey({}, other)).toBeNull();
  });

  it("follows DSH_HOME, so a per-instance home is checked", () => {
    const home = mkdtempSync(join(tmpdir(), "zulv-ds-quota-"));
    const dsh = join(home, "instances", "acme");
    mkdirSync(dsh, { recursive: true });
    writeFileSync(join(dsh, ".credentials.yaml"), "refs:\n  DEEPSEEK_API_KEY: sk-instance\n");
    expect(deepSeekApiKey({ DSH_HOME: dsh }, home)).toBe("sk-instance");
  });
});

describe("parseDeepSeekQuota", () => {
  it("reports the balance as credits on an API-key account", () => {
    const snapshot = parseDeepSeekQuota("deepseek", "deepseek", balance, 1);
    expect(snapshot.status).toBe("ok");
    expect(snapshot.accountType).toBe("apiKey");
    expect(snapshot.credits).toEqual({
      hasCredits: true,
      unlimited: false,
      balance: "¥110.00",
      kind: "money",
    });
    expect(snapshot.primary ?? null).toBeNull();
    expect(snapshot.workspace?.url).toBe("https://platform.deepseek.com/usage");
    expect(snapshot.message).toBeUndefined();
  });

  it("shows every currency and flags an account with nothing left", () => {
    const snapshot = parseDeepSeekQuota(
      "deepseek",
      "deepseek",
      {
        is_available: false,
        balance_infos: [
          { currency: "CNY", total_balance: "0.00" },
          { currency: "USD", total_balance: "0.00" },
        ],
      },
      1,
    );
    expect(snapshot.status).toBe("ok");
    expect(snapshot.credits?.balance).toBe("¥0.00 / $0.00");
    // 余额永远显示(0 也显示),用不了的原因单独给
    expect(snapshot.credits?.hasCredits).toBe(true);
    expect(snapshot.message).toBe("This DeepSeek account has no remaining balance.");
  });

  it("is unsupported when the key has no balance to report", () => {
    expect(
      parseDeepSeekQuota("deepseek", "deepseek", { is_available: true, balance_infos: [] }, 1)
        .status,
    ).toBe("unsupported");
    expect(parseDeepSeekQuota("deepseek", "deepseek", "nope", 1).status).toBe("error");
  });
});

describe("deepseekQuotaProbe", () => {
  const home = homeWithCredentials(["  DEEPSEEK_API_KEY: sk-file"]);

  it("asks the balance endpoint with the stored key", async () => {
    const seen: Array<{ url: string; auth: string | undefined }> = [];
    const probe = createDeepSeekQuotaProbe({
      home,
      fetchImpl: (async (url: string, init: RequestInit) => {
        seen.push({ url, auth: (init.headers as Record<string, string>).authorization });
        return new Response(JSON.stringify(balance), { status: 200 });
      }) as typeof fetch,
    });
    const snapshot = await probe.probe(target("deepseek", ["deepseek-acp"]));
    expect(seen).toEqual([
      { url: "https://api.deepseek.com/user/balance", auth: "Bearer sk-file" },
    ]);
    expect(snapshot.status).toBe("ok");
    expect(snapshot.credits?.balance).toBe("¥110.00");
  });

  it("does not call anything without a key, and reports the login command", async () => {
    const probe = createDeepSeekQuotaProbe({
      home: mkdtempSync(join(tmpdir(), "zulv-ds-quota-")),
      fetchImpl: (async () => {
        throw new Error("should not be called");
      }) as unknown as typeof fetch,
    });
    const snapshot = await probe.probe(target("deepseek", ["deepseek-acp"]));
    expect(snapshot.status).toBe("unauthenticated");
    expect(snapshot.message).toContain("deepseek-acp --setup");
  });

  it("reads a rejected key as unauthenticated and other failures as errors", async () => {
    const rejected = createDeepSeekQuotaProbe({
      home,
      fetchImpl: (async () => new Response("unauthorized", { status: 401 })) as typeof fetch,
    });
    expect((await rejected.probe(target("deepseek", ["deepseek-acp"]))).status).toBe(
      "unauthenticated",
    );

    const broken = createDeepSeekQuotaProbe({
      home,
      fetchImpl: (async () => new Response("boom", { status: 500 })) as typeof fetch,
    });
    const snapshot = await broken.probe(target("deepseek", ["deepseek-acp"]));
    expect(snapshot.status).toBe("error");
    expect(snapshot.message).toContain("HTTP 500");
  });
});
