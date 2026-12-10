import { describe, expect, it } from "vite-plus/test";
import { createAuth, createThrottle, loadOrCreateToken } from "./auth.ts";
import { openDatabase } from "../persistence/db.ts";

function make() {
  const db = openDatabase(":memory:");
  const owner = loadOrCreateToken(db);
  return { db, owner, auth: createAuth(db, owner) };
}

describe("createAuth", () => {
  it("gives the owner token every scope and rejects anything else", () => {
    const { auth, owner } = make();
    const result = auth.authenticate({ token: owner });
    expect(result?.identity).toMatchObject({ kind: "owner", sessionId: null });
    expect([...result!.identity.scopes].sort()).toEqual(["admin", "read", "terminal", "write"]);
    expect(auth.authenticate({ token: "nope" })).toBeNull();
    expect(auth.authenticate({ token: "" })).toBeNull();
  });

  it("exchanges a pairing code for a scoped session, exactly once", () => {
    const { auth } = make();
    const { code } = auth.createPairing({ label: "phone", scopes: ["read", "write"] });

    const first = auth.authenticate({ pairing: code });

    expect(first?.identity.kind).toBe("session");
    expect([...first!.identity.scopes].sort()).toEqual(["read", "write"]);
    expect(first?.sessionToken).toMatch(/^[0-9a-f]{64}$/);
    expect(auth.authenticate({ pairing: code })).toBeNull();
  });

  it("lets the session token log in later, with the same scopes", () => {
    const { auth } = make();
    const { code } = auth.createPairing({ label: "tablet", scopes: ["read"] });
    const { sessionToken, identity } = auth.authenticate({ pairing: code })!;

    const again = auth.authenticate({ token: sessionToken! });

    expect(again?.identity.sessionId).toBe(identity.sessionId);
    expect([...again!.identity.scopes]).toEqual(["read"]);
  });

  it("rejects expired and unknown pairing codes", () => {
    const { auth, db } = make();
    const { code } = auth.createPairing({ label: "late", scopes: ["read"] });
    db.prepare("UPDATE auth_pairings SET expires_at = '2000-01-01T00:00:00.000Z'").run();

    expect(auth.authenticate({ pairing: code })).toBeNull();
    expect(auth.authenticate({ pairing: "made-up" })).toBeNull();
  });

  it("clamps the pairing lifetime", () => {
    const { auth } = make();
    const long = auth.createPairing({ label: "x", scopes: ["read"], ttlSeconds: 999_999 });
    expect(Date.parse(long.expiresAt) - Date.now()).toBeLessThanOrEqual(3_600_000);
    const short = auth.createPairing({ label: "x", scopes: ["read"], ttlSeconds: -5 });
    expect(Date.parse(short.expiresAt) - Date.now()).toBeLessThanOrEqual(1_000);
  });

  it("stores only hashes, never the token or the code", () => {
    const { auth, db } = make();
    const { code } = auth.createPairing({ label: "x", scopes: ["read"] });
    const { sessionToken } = auth.authenticate({ pairing: code })!;
    const dump = JSON.stringify([
      db.prepare("SELECT * FROM auth_sessions").all(),
      db.prepare("SELECT * FROM auth_pairings").all(),
    ]);
    expect(dump).not.toContain(code);
    expect(dump).not.toContain(sessionToken!);
  });

  it("revokes a session so its token stops working", () => {
    const { auth } = make();
    const { code } = auth.createPairing({ label: "lost phone", scopes: ["read", "write"] });
    const { sessionToken, identity } = auth.authenticate({ pairing: code })!;

    expect(auth.revokeSession(identity.sessionId!)).toBe(true);

    expect(auth.authenticate({ token: sessionToken! })).toBeNull();
    expect(auth.revokeSession(identity.sessionId!)).toBe(false);
    expect(auth.listSessions(null)).toEqual([]);
  });

  it("lists live sessions and marks the current one", () => {
    const { auth } = make();
    const a = auth.authenticate({
      pairing: auth.createPairing({ label: "a", scopes: ["read"] }).code,
    })!;
    auth.authenticate({
      pairing: auth.createPairing({ label: "b", scopes: ["read", "write"] }).code,
    });

    const list = auth.listSessions(a.identity.sessionId);

    expect(list.map((s) => [s.label, s.current])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(list[1]!.scopes).toEqual(["read", "write"]);
    expect(list[0]!.lastSeenAt).not.toBeNull();
  });

  it("prunes expired pairing codes", () => {
    const { auth, db } = make();
    auth.createPairing({ label: "x", scopes: ["read"] });
    db.prepare("UPDATE auth_pairings SET expires_at = '2000-01-01T00:00:00.000Z'").run();
    auth.pruneExpiredPairings();
    expect(db.prepare("SELECT COUNT(*) AS n FROM auth_pairings").get()).toEqual({ n: 0 });
  });
});

describe("createThrottle", () => {
  it("blocks an address after too many failures within the window, then forgives", () => {
    let now = 0;
    const throttle = createThrottle({ max: 3, windowMs: 1000, now: () => now });
    expect(throttle.allowed("a")).toBe(true);
    for (let i = 0; i < 3; i += 1) throttle.fail("a");

    expect(throttle.allowed("a")).toBe(false);
    expect(throttle.allowed("b")).toBe(true);
    now = 1001;
    expect(throttle.allowed("a")).toBe(true);
  });

  it("resets on success", () => {
    const throttle = createThrottle({ max: 2 });
    throttle.fail("a");
    throttle.fail("a");
    throttle.reset("a");
    expect(throttle.allowed("a")).toBe(true);
  });
});
