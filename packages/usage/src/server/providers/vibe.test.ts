import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { createVibeQuotaProbe, isVibeTarget, parseVibeQuota } from "./vibe.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zulv-vibe-usage-"));
  tempDirs.push(dir);
  return dir;
}

/** 构造一个假 `vibe-acp` 可执行脚本,按收到的 JSON-RPC 请求逐条回复,并把收到的全部请求记到文件里。 */
function makeFakeVibe(
  dir: string,
  config: {
    readonly authStatus?: { readonly result?: unknown; readonly error?: unknown };
    readonly newSession?: { readonly result?: unknown; readonly error?: unknown };
    readonly accountRead?: { readonly result?: unknown; readonly error?: unknown };
    readonly identityRead?: { readonly result?: unknown; readonly error?: unknown };
  },
): { readonly bin: string; readonly logFile: string } {
  const logFile = path.join(dir, "requests.json");
  const bin = path.join(dir, "vibe-acp");
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const readline = require("node:readline");
const cfg = ${JSON.stringify(config)};
const log = [];
const write = (msg) => process.stdout.write(JSON.stringify(msg) + "\\n");
const respond = (id, spec, fallback) => {
  if (spec && spec.error) write({ jsonrpc: "2.0", id, error: spec.error });
  else write({ jsonrpc: "2.0", id, result: spec && "result" in spec ? spec.result : fallback });
};
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  log.push({ method: req.method, params: req.params });
  fs.writeFileSync(${JSON.stringify(logFile)}, JSON.stringify(log));
  if (req.method === "initialize") {
    write({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1 } });
  } else if (req.method === "_auth/status") {
    respond(req.id, cfg.authStatus, { authenticated: true });
  } else if (req.method === "session/new") {
    respond(req.id, cfg.newSession, { sessionId: "sess-vibe-1" });
  } else if (req.method === "_account/read") {
    respond(req.id, cfg.accountRead, { status: "ready" });
  } else if (req.method === "_identity/read") {
    respond(req.id, cfg.identityRead, {});
  } else if (req.method === "session/delete") {
    write({ jsonrpc: "2.0", id: req.id, result: {} });
  }
});
`;
  writeFileSync(bin, script, "utf8");
  chmodSync(bin, 0o755);
  return { bin, logFile };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("isVibeTarget", () => {
  it("matches vibe / mistral-vibe provider ids and vibe-acp binary names", () => {
    expect(isVibeTarget({ agentId: "vibe", provider: "vibe", command: ["vibe-acp"] })).toBe(true);
    expect(
      isVibeTarget({
        agentId: "work",
        provider: "mistral-vibe",
        command: ["/opt/bin/vibe-acp"],
      }),
    ).toBe(true);
    expect(
      isVibeTarget({
        agentId: "custom",
        provider: "custom",
        command: ["/usr/local/bin/vibe-acp"],
      }),
    ).toBe(true);
    expect(isVibeTarget({ agentId: "codex", provider: "codex", command: ["codex-acp"] })).toBe(
      false,
    );
  });
});

describe("parseVibeQuota", () => {
  const checkedAt = 1_700_000_000_000;

  it("parses monthly subscription budget, email, plan and workspace", () => {
    const snap = parseVibeQuota(
      "vibe",
      "vibe",
      {
        authStatus: { authenticated: true },
        account: {
          status: "ready",
          plan: { kind: "chat", name: "pro", title: "Vibe Pro" },
          budget: {
            usage_percentage: 42.34,
            reset_at: "2027-01-01T00:00:00Z",
            payg_enabled: false,
          },
        },
        identity: {
          id: "u-1",
          email: "dev@example.com",
          workspace: { id: "ws-1", name: "Acme" },
        },
        accountError: null,
      },
      checkedAt,
    );
    expect(snap).toEqual({
      agentId: "vibe",
      provider: "vibe",
      status: "ok",
      accountType: "subscription",
      planType: "Vibe Pro",
      email: "dev@example.com",
      primary: {
        id: "monthly",
        usedPercent: 42.3,
        windowDurationMins: null,
        resetsAt: Math.floor(Date.parse("2027-01-01T00:00:00Z") / 1000),
      },
      secondary: null,
      workspace: { name: "Acme", url: "https://console.mistral.ai/billing" },
      checkedAt,
    });
  });

  it("marks limited at 100% only when pay-as-you-go is disabled", () => {
    const paused = parseVibeQuota(
      "vibe",
      "vibe",
      {
        authStatus: { authenticated: true },
        account: {
          status: "ready",
          plan: { kind: "chat", name: "pro" },
          budget: { usage_percentage: 100, reset_at: null, payg_enabled: false },
        },
        identity: null,
        accountError: null,
      },
      checkedAt,
    );
    expect(paused.primary?.limited).toBe(true);

    const payg = parseVibeQuota(
      "vibe",
      "vibe",
      {
        authStatus: { authenticated: true },
        account: {
          status: "ready",
          plan: { kind: "chat", name: "pro" },
          budget: { usage_percentage: 120, reset_at: null, payg_enabled: true },
        },
        identity: null,
        accountError: null,
      },
      checkedAt,
    );
    expect(payg.primary?.usedPercent).toBe(100);
    expect(payg.primary?.limited).toBeUndefined();
  });

  it("reports apiKey mode for pay-per-use API and Codestral plans", () => {
    const snap = parseVibeQuota(
      "vibe",
      "vibe",
      {
        authStatus: { authenticated: true },
        account: {
          status: "ready",
          plan: { kind: "api", name: "api", title: "API" },
          budget: null,
        },
        identity: { email: "api@example.com" },
        accountError: null,
      },
      checkedAt,
    );
    expect(snap).toMatchObject({
      status: "ok",
      accountType: "apiKey",
      planType: "API",
      email: "api@example.com",
    });
  });

  it("reports unauthenticated when _auth/status or account status indicates missing credentials", () => {
    expect(
      parseVibeQuota(
        "vibe",
        "vibe",
        {
          authStatus: { authenticated: false },
          account: null,
          identity: null,
          accountError: null,
        },
        checkedAt,
      ).status,
    ).toBe("unauthenticated");

    expect(
      parseVibeQuota(
        "vibe",
        "vibe",
        {
          authStatus: null,
          account: { status: "missing_key" },
          identity: null,
          accountError: null,
        },
        checkedAt,
      ).status,
    ).toBe("unauthenticated");
  });

  it("reports unsupported when account has no budget or server lacks _account/read", () => {
    expect(
      parseVibeQuota(
        "vibe",
        "vibe",
        {
          authStatus: { authenticated: true },
          account: { status: "ready", plan: { kind: "chat", name: "TEAM" }, budget: null },
          identity: null,
          accountError: null,
        },
        checkedAt,
      ).status,
    ).toBe("unsupported");

    expect(
      parseVibeQuota(
        "vibe",
        "vibe",
        {
          authStatus: { authenticated: true },
          account: null,
          identity: null,
          accountError: { code: -32601, message: "Method not implemented" },
        },
        checkedAt,
      ).status,
    ).toBe("unsupported");
  });
});

describe.skipIf(process.platform === "win32")("vibeQuotaProbe", () => {
  it("queries _account/read and _identity/read and deletes the temporary session", async () => {
    const dir = makeTempDir();
    const { bin, logFile } = makeFakeVibe(dir, {
      authStatus: { result: { authenticated: true } },
      accountRead: {
        result: {
          status: "ready",
          plan: { kind: "chat", name: "pro", title: "Vibe Pro" },
          budget: {
            usage_percentage: 25,
            reset_at: "2027-02-01T00:00:00Z",
            payg_enabled: false,
          },
        },
      },
      identityRead: {
        result: {
          id: "u1",
          email: "vibe@example.com",
          organization: { id: "org1", name: "Mistral Org" },
        },
      },
    });
    const probe = createVibeQuotaProbe({ timeoutMs: 5_000 });
    const snap = await probe.probe({ agentId: "vibe", provider: "vibe", command: [bin] });
    expect(snap).toMatchObject({
      status: "ok",
      accountType: "subscription",
      planType: "Vibe Pro",
      email: "vibe@example.com",
      primary: { id: "monthly", usedPercent: 25 },
      workspace: { name: "Mistral Org", url: "https://console.mistral.ai/billing" },
    });
    const methods = (JSON.parse(readFileSync(logFile, "utf8")) as Array<{ method: string }>).map(
      (item) => item.method,
    );
    expect(methods).toEqual([
      "initialize",
      "_auth/status",
      "session/new",
      "_account/read",
      "_identity/read",
      "session/delete",
    ]);
  });

  it("stops immediately without opening a session when _auth/status reports unauthenticated", async () => {
    const dir = makeTempDir();
    const { bin, logFile } = makeFakeVibe(dir, {
      authStatus: { result: { authenticated: false } },
    });
    const probe = createVibeQuotaProbe({ timeoutMs: 5_000 });
    const snap = await probe.probe({ agentId: "vibe", provider: "vibe", command: [bin] });
    expect(snap.status).toBe("unauthenticated");
    const methods = (JSON.parse(readFileSync(logFile, "utf8")) as Array<{ method: string }>).map(
      (item) => item.method,
    );
    expect(methods).toEqual(["initialize", "_auth/status"]);
  });

  it("maps session/new -32000 to unauthenticated when _auth/status is absent", async () => {
    const dir = makeTempDir();
    const { bin } = makeFakeVibe(dir, {
      authStatus: { error: { code: -32601, message: "Method not implemented" } },
      newSession: { error: { code: -32000, message: "Sign in to Mistral to continue." } },
    });
    const probe = createVibeQuotaProbe({ timeoutMs: 5_000 });
    const snap = await probe.probe({ agentId: "vibe", provider: "vibe", command: [bin] });
    expect(snap.status).toBe("unauthenticated");
  });
});
