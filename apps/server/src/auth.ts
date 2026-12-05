import { ALL_SCOPES, type AuthSessionInfo, type PairingInfo, type Scope } from "@zulv/contracts";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { nowIso, tx, type Db } from "./db.ts";

/**
 * 服务端能让 agent 在本机执行命令,所以连接必须带凭据。
 * owner token 首次启动时随机生成并存进库里:服务端重启后浏览器带着旧 token 也能自动重连。
 */
export function loadOrCreateToken(db: Db): string {
  const row = db.prepare("SELECT value FROM meta WHERE key = 'auth_token'").get() as
    | { value: string }
    | undefined;
  if (row !== undefined) return row.value;
  const token = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO meta (key, value) VALUES ('auth_token', ?)").run(token);
  return token;
}

const digest = (value: string) => createHash("sha256").update(value).digest();
const hashHex = (value: string) => digest(value).toString("hex");

/** 常量时间比较;先做哈希,避免长度泄露。 */
export function tokensEqual(expected: string, actual: string): boolean {
  return timingSafeEqual(digest(expected), digest(actual));
}

export interface Identity {
  readonly kind: "owner" | "session";
  readonly sessionId: string | null;
  readonly scopes: ReadonlySet<Scope>;
}

export type Credential = { readonly token: string } | { readonly pairing: string };

export const MAX_PAIRING_TTL_SECONDS = 3600;
export const DEFAULT_PAIRING_TTL_SECONDS = 300;

const parseScopes = (json: string): Scope[] =>
  (JSON.parse(json) as string[]).filter((s): s is Scope => (ALL_SCOPES as string[]).includes(s));

/**
 * owner token(全部权限)、一次性配对码、以及配对换来的会话。
 * 会话 token 和配对码只存哈希:库泄露了也拿不到可用的凭据。
 */
export function createAuth(db: Db, ownerToken: string) {
  const owner: Identity = { kind: "owner", sessionId: null, scopes: new Set(ALL_SCOPES) };

  function sessionFor(token: string): Identity | null {
    const row = db
      .prepare(
        "SELECT session_id, scopes_json FROM auth_sessions WHERE token_hash = ? AND revoked_at IS NULL",
      )
      .get(hashHex(token)) as { session_id: string; scopes_json: string } | undefined;
    if (row === undefined) return null;
    db.prepare("UPDATE auth_sessions SET last_seen_at = ? WHERE session_id = ?").run(
      nowIso(),
      row.session_id,
    );
    return {
      kind: "session",
      sessionId: row.session_id,
      scopes: new Set(parseScopes(row.scopes_json)),
    };
  }

  /** 配对码只能用一次:原子地标记已用,再创建会话。 */
  function redeem(code: string): { identity: Identity; sessionToken: string } | null {
    return tx(db, () => {
      const row = db
        .prepare(
          `UPDATE auth_pairings SET used_at = ?
           WHERE code_hash = ? AND used_at IS NULL AND expires_at > ?
           RETURNING label, scopes_json`,
        )
        .get(nowIso(), hashHex(code), nowIso()) as
        | { label: string; scopes_json: string }
        | undefined;
      if (row === undefined) return null;
      const sessionToken = randomBytes(32).toString("hex");
      const sessionId = randomUUID();
      const now = nowIso();
      db.prepare(
        `INSERT INTO auth_sessions (session_id, token_hash, label, scopes_json, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(sessionId, hashHex(sessionToken), row.label, row.scopes_json, now, now);
      return {
        identity: {
          kind: "session" as const,
          sessionId,
          scopes: new Set(parseScopes(row.scopes_json)),
        },
        sessionToken,
      };
    });
  }

  return {
    /** 凭据有效就返回身份;配对码换会话时还带上新会话的 token。 */
    authenticate(credential: Credential): { identity: Identity; sessionToken?: string } | null {
      if ("pairing" in credential) return redeem(credential.pairing);
      if (tokensEqual(ownerToken, credential.token)) return { identity: owner };
      const identity = sessionFor(credential.token);
      return identity === null ? null : { identity };
    },

    createPairing(input: {
      label: string;
      scopes: ReadonlyArray<Scope>;
      ttlSeconds?: number | undefined;
    }): PairingInfo {
      const ttl = Math.min(
        Math.max(1, Math.floor(input.ttlSeconds ?? DEFAULT_PAIRING_TTL_SECONDS)),
        MAX_PAIRING_TTL_SECONDS,
      );
      const code = randomBytes(16).toString("base64url");
      const expiresAt = new Date(Date.now() + ttl * 1000).toISOString();
      db.prepare(
        "INSERT INTO auth_pairings (code_hash, label, scopes_json, expires_at) VALUES (?, ?, ?, ?)",
      ).run(
        hashHex(code),
        input.label.trim().slice(0, 80) || "device",
        JSON.stringify([...new Set(input.scopes)]),
        expiresAt,
      );
      return { code, expiresAt };
    },

    listSessions(currentSessionId: string | null): AuthSessionInfo[] {
      const rows = db
        .prepare(
          `SELECT session_id, label, scopes_json, created_at, last_seen_at
           FROM auth_sessions WHERE revoked_at IS NULL ORDER BY created_at, session_id`,
        )
        .all() as {
        session_id: string;
        label: string;
        scopes_json: string;
        created_at: string;
        last_seen_at: string | null;
      }[];
      return rows.map((row) => ({
        id: row.session_id,
        label: row.label,
        scopes: parseScopes(row.scopes_json),
        createdAt: row.created_at,
        lastSeenAt: row.last_seen_at,
        current: row.session_id === currentSessionId,
      }));
    },

    /** 撤销会话:它的 token 立刻失效。返回是否有这个(未撤销的)会话。 */
    revokeSession(sessionId: string): boolean {
      const result = db
        .prepare(
          "UPDATE auth_sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at IS NULL",
        )
        .run(nowIso(), sessionId);
      return Number(result.changes) > 0;
    },

    /** 清理过期的配对码。 */
    pruneExpiredPairings(): void {
      db.prepare("DELETE FROM auth_pairings WHERE expires_at < ?").run(nowIso());
    },
  };
}

export type Auth = ReturnType<typeof createAuth>;

/**
 * 按来源地址限制登录失败次数:窗口内失败太多就先不再校验凭据。
 * 凭据本身是 128 位以上的随机数,猜不出来;这里是为了不让别人白白消耗服务端。
 */
export function createThrottle(
  options: { max?: number; windowMs?: number; now?: () => number } = {},
) {
  const max = options.max ?? 10;
  const windowMs = options.windowMs ?? 60_000;
  const now = options.now ?? Date.now;
  const failures = new Map<string, number[]>();
  const recent = (address: string) => {
    const kept = (failures.get(address) ?? []).filter((t) => now() - t < windowMs);
    if (kept.length === 0) failures.delete(address);
    else failures.set(address, kept);
    return kept;
  };
  return {
    allowed: (address: string): boolean => recent(address).length < max,
    fail(address: string): void {
      failures.set(address, [...recent(address), now()]);
    },
    reset: (address: string): void => void failures.delete(address),
  };
}

export type Throttle = ReturnType<typeof createThrottle>;
