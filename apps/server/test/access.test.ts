import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { loadOrCreateToken } from "../src/api/auth.ts";
import { startCore, type Core } from "../src/core.ts";
import { allowedOriginsFor } from "../src/api/origin.ts";
import { startWsServer, type WsServer } from "../src/api/ws.ts";
import {
  createThread,
  fakeAgentAdapter,
  id,
  messageCommand,
  tempDir,
  singleAgent,
} from "./helpers.ts";
import { TestClient } from "./wsClient.ts";

let core: Core;
let server: WsServer;
let owner: string;
const clients: TestClient[] = [];

async function setup(options: { webDist?: string; throttleMax?: number } = {}) {
  core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter()),
    terminals: { shell: "/bin/sh", shellArgs: [] },
  });
  owner = loadOrCreateToken(core.db);
  server = await startWsServer({
    core,
    token: owner,
    port: 0,
    allowedOrigins: allowedOriginsFor([5173]),
    mode: "dev",
    ...(options.webDist === undefined ? {} : { webDist: options.webDist }),
  });
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await server?.close();
  await core?.close();
});

async function login(credential: { token: string } | { pairing: string }) {
  const client = await TestClient.open(server.port);
  clients.push(client);
  const hello = await client.request("hello", credential);
  return { client, hello };
}

/** owner 生成一个配对码,新设备用它登录,返回新设备的连接和会话 token。 */
async function pair(scopes: string[], label = "device") {
  const { client: admin } = await login({ token: owner });
  const { code } = await admin.request("createPairing", { label, scopes });
  const paired = await login({ pairing: code });
  return { admin, ...paired, code };
}

describe("scoped sessions", () => {
  it("returns the scopes, the session id and (once) the session token on a pairing login", async () => {
    await setup();
    const { hello } = await pair(["read", "write"], "phone");
    expect(hello.scopes).toEqual(["read", "write"]);
    expect(hello.sessionId).toEqual(expect.any(String));
    expect(hello.sessionToken).toMatch(/^[0-9a-f]{64}$/);

    const again = await login({ token: hello.sessionToken });
    expect(again.hello.sessionToken).toBeUndefined();
    expect(again.hello.sessionId).toBe(hello.sessionId);
  });

  it("makes a pairing code single-use", async () => {
    await setup();
    const { code } = await pair(["read"]);
    const second = await TestClient.open(server.port);
    clients.push(second);
    await expect(second.request("hello", { pairing: code })).rejects.toMatchObject({
      code: "unauthorized",
    });
  });

  it("lets a read-only session look but not touch", async () => {
    await setup();
    const { threadId } = createThread(core);
    const { client } = await pair(["read"]);

    const [project] = await client.request("listProjects");
    expect(await client.request("getProjectIcon", { projectId: project!.id })).toEqual({
      dataUrl: null,
    });
    expect(await client.request("listProjects")).toHaveLength(1);
    expect((await client.request("listAgents")).agents).toHaveLength(1);
    await client.subscribe("subscribeThread", { threadId });
    // 检测到的服务只是端口和地址,只读连接也能看
    await client.subscribe("subscribePorts", { threadId });
    for (const [method, params] of [
      ["dispatchCommand", messageCommand(threadId, "hi")],
      ["openTerminal", { threadId, cols: 80, rows: 24 }],
      ["subscribeTerminal", { threadId }],
      ["terminalInput", { threadId, data: "ls\n" }],
      ["addProject", { path: tempDir() }],
      ["listDirectory", {}],
      ["listWorkspaceDirectory", { projectId: project!.id, path: "" }],
      ["openScratchProject", undefined],
      ["createPairing", { label: "x", scopes: ["read"] }],
      ["listAuthSessions", undefined],
      ["getServerSettings", undefined],
      ["updateServerSettings", { autoSettleDays: 1 }],
      ["probeAgent", { agentId: "acp" }],
      ["checkAgents", {}],
      ["getAgentVersions", {}],
      ["upgradeAgent", { agentId: "acp" }],
      ["upgradeAgentPackage", { agentId: "acp", packageId: "cli" }],
      ["saveAgent", { name: "x", kind: "acp", command: "x" }],
      ["getAgentAuth", { agentId: "acp" }],
      ["startAgentAuth", { agentId: "acp", methodId: "x" }],
      [
        "respondAgentAuth",
        {
          agentId: "acp",
          flowId: "f",
          interactionId: "i",
          response: { type: "browser", action: "accept" },
        },
      ],
      ["cancelAgentAuth", { agentId: "acp" }],
      ["logoutAgent", { agentId: "acp" }],
      ["searchAcpRegistry", { query: "x" }],
      ["prepareAcpRegistryAgent", { registryId: "x" }],
      ["getAcpRegistryInstallProgress", { registryId: "x" }],
      ["addAgent", { source: "command", name: "x", command: "x" }],
      ["getAgentEnv", { agentId: "x" }],
      ["setAgentEnv", { agentId: "x", env: {} }],
      ["setAgentProfile", { agentId: "x", profile: { mode: "default" } }],
      ["setAgentColor", { agentId: "x", color: "#3d8bff" }],
      ["removeAgent", { agentId: "x" }],
      ["getAgentModels", { agentId: "acp" }],
      ["fetchAgentModels", { agentId: "acp" }],
      ["updateAgentModels", { agentId: "acp", hidden: [] }],
      ["setModelFavorite", { agentId: "acp", modelId: "m", favorite: true }],
      ["setAgentEnabled", { agentId: "acp", enabled: false }],
    ] as const)
      await expect(client.request(method, params)).rejects.toMatchObject({ code: "forbidden" });
    expect(core.terminals.count()).toBe(0);
  });

  it("lets a write session drive agents but not use terminals or manage devices", async () => {
    await setup();
    const { threadId } = createThread(core);
    const { client } = await pair(["read", "write"]);

    await client.request("dispatchCommand", messageCommand(threadId, "hello"));
    await expect(
      client.request("openTerminal", { threadId, cols: 80, rows: 24 }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      client.request("createPairing", { label: "x", scopes: ["admin"] }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("gives a terminal scope access to terminals only", async () => {
    await setup();
    const { threadId } = createThread(core);
    const { client } = await pair(["read", "terminal"]);

    expect(await client.request("openTerminal", { threadId, cols: 80, rows: 24 })).toMatchObject({
      exited: null,
    });
    await expect(
      client.request("dispatchCommand", {
        type: "thread.delete",
        commandId: id("c"),
        threadId,
        discardWorktree: false,
      }),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("only lets an admin session create pairings and list or revoke sessions", async () => {
    await setup();
    const { client } = await pair(["read", "admin"], "second admin");
    const { code } = await client.request("createPairing", { label: "friend", scopes: ["read"] });
    expect(code).toEqual(expect.any(String));
    const sessions = await client.request("listAuthSessions");
    expect(sessions.map((s: { label: string; current: boolean }) => [s.label, s.current])).toEqual([
      ["second admin", true],
    ]);
    await expect(client.request("createPairing", { label: "x", scopes: [] })).rejects.toMatchObject(
      { code: "invalid" },
    );
  });

  it("disconnects a session the moment it is revoked, and refuses its token afterwards", async () => {
    await setup();
    const { admin, client, hello } = await pair(["read", "write"], "lost phone");

    await admin.request("revokeAuthSession", { sessionId: hello.sessionId });

    expect(await client.closed).toBe(1008);
    const retry = await TestClient.open(server.port);
    clients.push(retry);
    await expect(retry.request("hello", { token: hello.sessionToken })).rejects.toMatchObject({
      code: "unauthorized",
    });
    await expect(
      admin.request("revokeAuthSession", { sessionId: hello.sessionId }),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("stops checking credentials from an address that keeps failing", async () => {
    await setup();
    for (let i = 0; i < 10; i += 1) {
      const client = await TestClient.open(server.port);
      clients.push(client);
      await expect(client.request("hello", { token: `wrong-${i}` })).rejects.toMatchObject({
        code: "unauthorized",
      });
    }
    const blocked = await TestClient.open(server.port);
    clients.push(blocked);
    await expect(blocked.request("hello", { token: owner })).rejects.toMatchObject({
      code: "unauthorized",
      message: "Too many attempts.",
    });
  });
});

describe("serving the built web UI", () => {
  function makeDist() {
    const dist = tempDir("ade-dist-");
    mkdirSync(join(dist, "assets"));
    writeFileSync(join(dist, "index.html"), "<!doctype html><title>zulv</title>");
    writeFileSync(join(dist, "assets", "app-abc123.js"), "console.log(1)");
    writeFileSync(join(tempDir("ade-secret-"), "secret.txt"), "top secret");
    return dist;
  }
  const get = (path: string) => fetch(`http://127.0.0.1:${server.port}${path}`);

  it("serves index.html with a content security policy, and long-lived caching for hashed assets", async () => {
    await setup({ webDist: makeDist() });
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("<title>zulv</title>");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    // 网页版内置浏览器的预览在别的端口,iframe 只能按协议放行
    expect(page.headers.get("content-security-policy")).toContain("frame-src http: https:");
    expect(page.headers.get("cache-control")).toBe("no-cache");
    const asset = await get("/assets/app-abc123.js");
    expect(asset.headers.get("content-type")).toContain("javascript");
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(asset.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("does not follow paths out of the web root", async () => {
    await setup({ webDist: makeDist() });
    for (const path of [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/assets/../../secret.txt",
      "/%2e%2e%2fsecret.txt",
    ])
      expect((await get(path)).status).toBe(404);
    expect((await get("/assets")).status).toBe(404);
    expect((await get("/missing.js")).status).toBe(404);
  });

  it("falls back to index.html for client-side routes, but not for assets or /ws", async () => {
    await setup({ webDist: makeDist() });
    for (const path of ["/threads/abc", "/threads/abc?x=1", "/settings/appearance"]) {
      const page = await get(path);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("<title>zulv</title>");
      expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
      expect(page.headers.get("cache-control")).toBe("no-cache");
    }
    for (const path of ["/assets/missing.js", "/assets/missing", "/ws"])
      expect((await get(path)).status).toBe(404);
  });

  it("serves nothing but /ws when no web build is configured", async () => {
    await setup();
    expect((await get("/")).status).toBe(404);
  });
});
