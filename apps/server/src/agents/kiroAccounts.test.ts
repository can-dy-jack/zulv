import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, describe, expect, it } from "vite-plus/test";
import type { AgentQuotaSnapshot } from "@zulv/contracts";
import { createKiroAccounts, parseKiroAccounts } from "./kiroAccounts.ts";
import type { AgentRegistry } from "./agents.ts";

const root = mkdtempSync(join(tmpdir(), "kiro-accounts-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("parseKiroAccounts", () => {
  it("accepts trailing commas without touching strings", () => {
    const parsed = parseKiroAccounts('[{"refreshToken":"a,]b","provider":"Google",},\n ]');
    expect(parsed).toMatchObject([{ refreshToken: "a,]b", provider: "google" }]);
  });

  it("accepts a single object and an accounts wrapper", () => {
    expect(parseKiroAccounts('{"refreshToken":"a"}')).toHaveLength(1);
    expect(
      parseKiroAccounts('{"accounts":[{"refreshToken":"a"},{"refreshToken":"b"}]}'),
    ).toHaveLength(2);
  });

  it("rejects account kinds that were not verified", () => {
    expect(
      parseKiroAccounts('[{"refreshToken":"a","clientId":"c"},{"provider":"Google"}]'),
    ).toEqual([{ unsupported: true }, { unsupported: true }]);
  });

  it("reports bad and empty input", () => {
    expect(parseKiroAccounts("refreshToken=abc")).toBe("json");
    expect(parseKiroAccounts("[]")).toBe("empty");
  });
});

/** 假的注册表和 CLI:`init` 建库,探测时模拟 kiro-cli 换令牌。 */
function harness(exchange: (home: string) => boolean) {
  const added = new Map<string, string>();
  const names = new Map<string, string>();
  const agents = {
    add: ({ agentId }: { agentId: string }) => added.set(agentId, join(root, agentId)),
    remove: (agentId: string) => added.delete(agentId),
    save: ({ agentId, name }: { agentId: string; name: string }) => names.set(agentId, name),
    list: () => ({
      agents: [...added.keys()].map((id) => ({ id, base: "kiro" })),
    }),
    launchSpec: (agentId: string) => ({
      command: "kiro-cli",
      args: ["acp"],
      env: { HOME: added.get(agentId) ?? join(root, "default") },
    }),
  } as unknown as AgentRegistry;
  const dbOf = (home: string) =>
    new DatabaseSync(join(home, "Library", "Application Support", "kiro-cli", "data.sqlite3"));
  const accounts = createKiroAccounts({
    agents,
    init: async (_command, env) => {
      mkdirSync(join(env.HOME!, "Library", "Application Support", "kiro-cli"), { recursive: true });
      const db = dbOf(env.HOME!);
      db.exec("CREATE TABLE auth_kv (key TEXT PRIMARY KEY, value TEXT)");
      db.exec("CREATE TABLE state (key TEXT PRIMARY KEY, value BLOB)");
      db.close();
    },
    probe: {
      id: "kiro",
      matches: () => true,
      probe: async (target) => {
        const home = target.env!.HOME!;
        const ok = exchange(home);
        if (ok) {
          const db = dbOf(home);
          db.exec(
            "UPDATE auth_kv SET value = json_set(value, '$.access_token', 'fresh') WHERE key = 'kirocli:social:token'",
          );
          db.close();
        }
        const snapshot = ok ? { email: "me@example.com" } : { message: "bad token secret-2" };
        return snapshot as unknown as AgentQuotaSnapshot;
      },
    },
  });
  return { accounts, added, names };
}

describe("importing Kiro accounts", () => {
  it("creates one named instance per account and skips duplicates", async () => {
    const { accounts, added, names } = harness(() => true);
    const result = await accounts.import({
      json: '[{"refreshToken":"secret-1"},{"refreshToken":"secret-1"}]',
    });
    expect(result.accounts.map((item) => item.status)).toEqual(["imported", "duplicate"]);
    expect([...added.keys()]).toEqual([result.accounts[0]!.agentId]);
    expect([...names.values()]).toEqual(["Kiro (me)"]);
  });

  it("removes the instance when sign-in fails and keeps the token out of the reason", async () => {
    const { accounts, added } = harness(() => false);
    const result = await accounts.import({ json: '{"refreshToken":"secret-2"}' });
    expect(result.accounts).toEqual([{ status: "failed", detail: "bad token …" }]);
    expect(added.size).toBe(0);
  });
});
