import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { AgentAccountImport } from "@zulv/contracts";
import { execCommand } from "@zulv/provider-core/server/exec";
import { kiroQuotaProbe, type QuotaProbe } from "@zulv/usage/server";
import { KIRO_DATA_PATH } from "./agentProfile.ts";
import type { AgentRegistry } from "./agents.ts";

/**
 * 从账号 JSON 建 Kiro 实例。只把 refreshToken 和一个过期的 access token 写进账号目录里
 * kiro-cli 自己的库,换令牌由 kiro-cli 做(查额度时就会换),zulv 不碰 Kiro 的认证接口。
 * kiro-cli 3.14.0、macOS 实测;只核对过 Google / GitHub 的社交登录。
 */

const BASE = "kiro";
const MAX_ACCOUNTS = 50;
const MAX_JSON_LENGTH = 512 * 1024;
const INIT_TIMEOUT_MS = 30_000;
const TOKEN_KEY = "kirocli:social:token";
const PLACEHOLDER = "expired";
// 社交登录共用的默认 profile;缺了它 kiro-cli 换令牌时会直接登出
const SOCIAL_PROFILE_ARN = "arn:aws:codewhisperer:us-east-1:699475941385:profile/EHGA3GRVQMUK";

type Account =
  | {
      readonly refreshToken: string;
      readonly provider: "google" | "github";
      readonly profileArn: string;
    }
  | { readonly unsupported: true };

/** 去掉对象和数组末尾多余的逗号(卖家给的 JSON 常带),字符串里的不动。 */
function stripTrailingCommas(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inString) {
      out += char;
      if (char === "\\") out += text[(i += 1)] ?? "";
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    if (char === "," && /^\s*[\]}]/.test(text.slice(i + 1))) continue;
    out += char;
  }
  return out;
}

const stringOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function accountOf(raw: unknown): Account {
  if (raw === null || typeof raw !== "object") return { unsupported: true };
  const entry = raw as Record<string, unknown>;
  const refreshToken = stringOf(entry.refreshToken ?? entry.refresh_token);
  const provider = stringOf(entry.provider).toLowerCase() || "google";
  // 带 client 注册信息的是 Builder ID / 企业登录,存法不同,没核对过
  if (entry.clientId !== undefined || entry.clientSecret !== undefined)
    return { unsupported: true };
  if (refreshToken === "" || (provider !== "google" && provider !== "github"))
    return { unsupported: true };
  const profileArn = stringOf(entry.profileArn ?? entry.profile_arn) || SOCIAL_PROFILE_ARN;
  return { refreshToken, provider, profileArn };
}

/** 认单个对象、数组和 `{ "accounts": [...] }`。解析失败的报错里可能带凭据,所以不往外传。 */
export function parseKiroAccounts(json: string): ReadonlyArray<Account> | "json" | "empty" {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripTrailingCommas(json.replace(/^\uFEFF/, "")));
  } catch {
    return "json";
  }
  const wrapped = (parsed as { accounts?: unknown } | null)?.accounts;
  const list = Array.isArray(parsed) ? parsed : Array.isArray(wrapped) ? wrapped : [parsed];
  return list.length === 0 ? "empty" : list.map(accountOf);
}

const dbPathOf = (home: string): string => join(home, ...KIRO_DATA_PATH, "data.sqlite3");

interface StoredToken {
  readonly access_token?: string;
  readonly refresh_token?: string;
}

function readToken(home: string): StoredToken | null {
  try {
    const db = new DatabaseSync(dbPathOf(home), { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM auth_kv WHERE key = ?").get(TOKEN_KEY) as
        | { value: string }
        | undefined;
      return row === undefined ? null : (JSON.parse(row.value) as StoredToken);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function writeToken(home: string, account: Exclude<Account, { unsupported: true }>): void {
  // 表由 kiro-cli 自己建:库不在就让它报错,别抢在它的迁移前面建表
  const db = new DatabaseSync(dbPathOf(home), { timeout: 5_000 });
  try {
    db.prepare("INSERT OR REPLACE INTO auth_kv (key, value) VALUES (?, ?)").run(
      TOKEN_KEY,
      JSON.stringify({
        access_token: PLACEHOLDER,
        refresh_token: account.refreshToken,
        expires_at: "2000-01-01T00:00:00Z",
        provider: account.provider,
        profile_arn: account.profileArn,
      }),
    );
    db.prepare("INSERT OR REPLACE INTO state (key, value) VALUES (?, ?)").run(
      "api.codewhisperer.profile",
      JSON.stringify({ arn: account.profileArn, profile_name: "Social_Default_Profile" }),
    );
  } finally {
    db.close();
  }
}

/** 让 kiro-cli 在这个账号目录里建库:`whoami` 不开会话,没登录退出码非 0,不算错。 */
const initWithWhoami = (command: string, env: NodeJS.ProcessEnv): Promise<void> =>
  new Promise((resolve) => {
    execCommand(command, ["whoami"], { env, timeout: INIT_TIMEOUT_MS }, () => resolve());
  });

export interface KiroAccountsOptions {
  readonly agents: AgentRegistry;
  readonly probe?: QuotaProbe;
  readonly init?: (command: string, env: NodeJS.ProcessEnv) => Promise<void>;
}

export function createKiroAccounts({
  agents,
  probe = kiroQuotaProbe,
  init = initWithWhoami,
}: KiroAccountsOptions) {
  /** 现有实例里已经存着的 refreshToken:同一个账号两份会互相顶掉续期。 */
  const knownTokens = (): Set<string> => {
    const known = new Set<string>();
    for (const agent of agents.list().agents) {
      if ((agent.base ?? agent.id) !== BASE) continue;
      const spec = agents.launchSpec(agent.id);
      // 默认账号不设 HOME
      const token = spec === null ? null : readToken(spec.env.HOME ?? homedir());
      if (token?.refresh_token !== undefined) known.add(token.refresh_token);
    }
    return known;
  };

  async function importOne(
    account: Account,
    known: Set<string>,
    shareConfig: boolean,
  ): Promise<AgentAccountImport["accounts"][number]> {
    if ("unsupported" in account) return { status: "unsupported" };
    if (known.has(account.refreshToken)) return { status: "duplicate" };
    const agentId = `${BASE}_${randomUUID().slice(0, 8)}`;
    const redact = (text: string) => text.replaceAll(account.refreshToken, "…");
    let keep = false;
    try {
      agents.add({
        source: "builtin",
        base: BASE,
        agentId,
        profile: { mode: "managed", ...(shareConfig ? { shareConfig: true } : {}) },
      });
      const spec = agents.launchSpec(agentId);
      const home = spec?.env.HOME;
      if (spec === null || home === undefined) throw new Error("Kiro CLI is not available.");
      await init(spec.command, { ...process.env, ...spec.env });
      writeToken(home, account);
      const snapshot = await probe.probe({
        agentId,
        provider: BASE,
        command: [spec.command, ...spec.args],
        env: spec.env,
      });
      // 令牌换到了就留下:之后只是额度没查出来,删掉反而丢了可能已经换新的 refreshToken
      const access = readToken(home)?.access_token;
      if (access === undefined || access === PLACEHOLDER)
        return { status: "failed", detail: redact(snapshot.message ?? "Sign-in failed.") };
      keep = true;
      known.add(account.refreshToken);
      const email = snapshot.email ?? undefined;
      if (email !== undefined)
        agents.save({
          agentId,
          name: `Kiro (${email.split("@")[0]})`,
          kind: "acp",
          command: "",
        });
      return { status: "imported", agentId, ...(email === undefined ? {} : { email }) };
    } catch (error) {
      return {
        status: "failed",
        detail: redact(error instanceof Error ? error.message : String(error)),
        ...(keep ? { agentId } : {}),
      };
    } finally {
      // 没登录上的不留空实例
      if (!keep && agents.list().agents.some((agent) => agent.id === agentId))
        agents.remove(agentId);
    }
  }

  async function run({
    json,
    shareConfig = true,
  }: {
    readonly json: string;
    readonly shareConfig?: boolean;
  }): Promise<AgentAccountImport> {
    if (json.length > MAX_JSON_LENGTH) return { problem: "tooMany", accounts: [] };
    const parsed = parseKiroAccounts(json);
    if (typeof parsed === "string") return { problem: parsed, accounts: [] };
    if (parsed.length > MAX_ACCOUNTS) return { problem: "tooMany", accounts: [] };
    if (agents.launchSpec(BASE) === null) return { problem: "notInstalled", accounts: [] };
    const known = knownTokens();
    const accounts: AgentAccountImport["accounts"][number][] = [];
    for (const account of parsed) accounts.push(await importOne(account, known, shareConfig));
    return { accounts };
  }

  // 一次只导一批:两批同时跑会都通过查重
  let queue: Promise<unknown> = Promise.resolve();
  return {
    import(input: { readonly json: string; readonly shareConfig?: boolean }) {
      const next = queue.then(() => run(input));
      queue = next.catch(() => {});
      return next;
    },
  };
}
