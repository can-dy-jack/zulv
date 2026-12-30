import { afterEach, describe, expect, it } from "vite-plus/test";
import { createAuth, loadOrCreateToken } from "../src/api/auth.ts";
import { startCore, type Core } from "../src/core.ts";
import { allowedOriginsFor } from "../src/api/origin.ts";
import { addProject } from "../src/workspace/projects.ts";
import { startWsServer, type WsServer } from "../src/api/ws.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import { TestClient } from "./wsClient.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  FAKE_AGENT,
  FAKE_PI,
  createThread,
  fakeAgentAdapter,
  fakePiAdapter,
  id,
  messageCommand,
  runStatus,
  tempDir,
  waitForProjection,
  singleAgent,
} from "./helpers.ts";

let core: Core;
let server: WsServer;
let owner: string;

async function setup(agentArgs: string[] = ["--mcp-http"], pluginsRoot?: string) {
  core = startCore({
    dbPath: ":memory:",
    ...(pluginsRoot === undefined ? {} : { pluginsRoot }),
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...agentArgs])),
  });
  owner = loadOrCreateToken(core.db);
  server = await startWsServer({
    core,
    token: owner,
    port: 0,
    allowedOrigins: allowedOriginsFor([5173]),
  });
}
afterEach(async () => {
  await server?.close();
  await core?.close();
});

const url = () => `http://127.0.0.1:${server.port}/mcp`;

async function post(
  body: unknown,
  token: string | null = owner,
  headers: Record<string, string> = {},
) {
  const response = await fetch(url(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, json: text === "" ? null : JSON.parse(text) };
}

const call = (name: string, args: unknown = {}, token: string | null = owner) =>
  post(
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
    token,
  ).then(({ json }) => ({
    isError: json.result?.isError === true,
    text: json.result?.content?.[0]?.text as string,
    json,
  }));

const payload = (result: { text: string }) => JSON.parse(result.text);

/** 配对出一个只带这些权限的会话 token。 */
function sessionToken(scopes: Array<"read" | "write" | "terminal" | "admin">) {
  const auth = createAuth(core.db, owner);
  return auth.authenticate({ pairing: auth.createPairing({ label: "t", scopes }).code })!
    .sessionToken!;
}

describe("MCP endpoint: protocol and access", () => {
  it("rejects requests without a valid bearer token", async () => {
    await setup();
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, null)).status).toBe(401);
    expect((await post({ jsonrpc: "2.0", id: 1, method: "ping" }, "wrong")).status).toBe(401);
  });

  it("only accepts POST, and refuses browser origins that are not allowed", async () => {
    await setup();
    expect((await fetch(url(), { headers: { authorization: `Bearer ${owner}` } })).status).toBe(
      405,
    );
    expect(
      (
        await post({ jsonrpc: "2.0", id: 1, method: "ping" }, owner, {
          origin: "https://evil.example",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await post({ jsonrpc: "2.0", id: 1, method: "ping" }, owner, {
          origin: "http://127.0.0.1:5173",
        })
      ).status,
    ).toBe(200);
  });

  it("negotiates the protocol version and answers ping; notifications get 202", async () => {
    await setup();
    const init = await post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26" },
    });
    expect(init.json.result).toMatchObject({
      protocolVersion: "2025-03-26",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "zulv" },
    });
    const unknown = await post({
      jsonrpc: "2.0",
      id: 2,
      method: "initialize",
      params: { protocolVersion: "1999-01-01" },
    });
    expect(unknown.json.result.protocolVersion).toBe("2025-06-18");
    expect((await post({ jsonrpc: "2.0", id: 3, method: "ping" })).json.result).toEqual({});
    expect((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
  });

  it("returns JSON-RPC errors for unknown methods and tools, and tool errors for bad arguments", async () => {
    await setup();
    expect((await post({ jsonrpc: "2.0", id: 1, method: "nope" })).json.error.code).toBe(-32601);
    expect(
      (await post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "nope" } })).json
        .error.code,
    ).toBe(-32602);
    const bad = await call("get_thread", { threadId: 5 });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("Invalid arguments");
    const text = await fetch(url(), {
      method: "POST",
      headers: { authorization: `Bearer ${owner}` },
      body: "{not json",
    });
    expect(text.status).toBe(400);
  });

  it("lists every tool for the owner, and only the read-only ones for a read session", async () => {
    await setup();
    const names = async (token: string) =>
      (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token)).json.result.tools.map(
        (t: { name: string }) => t.name,
      );
    expect(await names(owner)).toEqual([
      "list_projects",
      "list_agents",
      "list_threads",
      "get_thread",
      "get_turn_diff",
      "create_thread",
      "set_thread_agent",
      "set_thread_model",
      "set_thread_thinking_level",
      "set_thread_ultracode",
      "set_thread_speed",
      "set_thread_plan_mode",
      "set_thread_context_window",
      "compact_thread",
      "send_message",
    ]);
    expect(await names(sessionToken(["read"]))).toEqual([
      "list_projects",
      "list_agents",
      "list_threads",
      "get_thread",
      "get_turn_diff",
    ]);
    const tools = (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).json.result.tools;
    expect(tools.find((t: { name: string }) => t.name === "get_thread").annotations).toEqual({
      readOnlyHint: true,
    });
    expect(tools.find((t: { name: string }) => t.name === "send_message").annotations).toEqual({
      readOnlyHint: false,
    });
  });

  it("refuses write tools to a read-only session with a clear error", async () => {
    await setup();
    const { threadId } = createThread(core);
    const result = await call("send_message", { threadId, text: "hi" }, sessionToken(["read"]));
    expect(result.isError).toBe(true);
    expect(result.text).toContain('lacks the "write" scope');
  });
});

describe("MCP tools", () => {
  it("lists projects and threads, and reads a thread with its recent items", async () => {
    await setup();
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "hello there");
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, (p) => runStatus(p, command.runId) === "completed");

    expect(payload(await call("list_projects"))).toHaveLength(1);
    expect(payload(await call("list_threads"))[0]).toMatchObject({
      id: threadId,
      latestRun: { id: command.runId, status: "completed" },
    });
    const thread = payload(await call("get_thread", { threadId, lastItems: 1 }));
    expect(thread.thread.id).toBe(threadId);
    expect(thread.items).toEqual([
      { type: "assistant_message", status: "completed", text: "echo: hello there " },
    ]);
    expect(thread.runs).toEqual([
      { id: command.runId, ordinal: 1, status: "completed", error: null },
    ]);
  });

  it("truncates long item texts", async () => {
    await setup();
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "x".repeat(5000));
    core.sink.dispatch(command);
    await waitForProjection(core, threadId, (p) => runStatus(p, command.runId) === "completed");

    const thread = payload(await call("get_thread", { threadId }));

    expect(thread.items[0].text.length).toBeLessThan(2100);
    expect(thread.items[0].text).toContain("truncated");
  });

  it("reports unknown threads and a missing diff as tool errors", async () => {
    await setup();
    const { threadId } = createThread(core);
    expect((await call("get_thread", { threadId: "nope" })).text).toBe("Unknown thread.");
    const diff = await call("get_turn_diff", { threadId, runId: "nope" });
    expect(diff.isError).toBe(true);
  });

  it("turns Ultracode on and off for a thread, and can create a thread with it on", async () => {
    await setup();
    const project = addProject(core.db, tempDir("ade-mcp-proj-"));
    const created = payload(
      await call("create_thread", { projectId: project.id, title: "uc", ultracode: true }),
    );
    const read = async () =>
      payload(await call("get_thread", { threadId: created.threadId })).thread.ultracode;
    expect(await read()).toBe(true);

    expect(
      payload(await call("set_thread_ultracode", { threadId: created.threadId, ultracode: false })),
    ).toEqual({
      threadId: created.threadId,
      ultracode: false,
    });
    expect(await read()).toBe(false);
    await call("set_thread_ultracode", { threadId: created.threadId, ultracode: true });
    expect(await read()).toBe(true);
  });

  it("rejects bad Ultracode arguments and unknown threads, and a read session cannot set it", async () => {
    await setup();
    const { threadId } = createThread(core);
    const bad = await call("set_thread_ultracode", { threadId, ultracode: "yes" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("Invalid arguments");
    expect((await call("set_thread_ultracode", { threadId: "nope", ultracode: true })).text).toBe(
      "Unknown thread.",
    );
    const denied = await call(
      "set_thread_ultracode",
      { threadId, ultracode: true },
      sessionToken(["read"]),
    );
    expect(denied.isError).toBe(true);
    expect(denied.text).toContain('lacks the "write" scope');
  });

  it("creates a thread and sends it a message; a busy thread queues", async () => {
    await setup();
    const project = addProject(core.db, tempDir("ade-mcp-proj-"));

    const created = payload(
      await call("create_thread", { projectId: project.id, title: "from mcp" }),
    );
    const first = payload(await call("send_message", { threadId: created.threadId, text: "one" }));
    const second = payload(await call("send_message", { threadId: created.threadId, text: "two" }));

    expect(first.queued).toBe(false);
    expect(second.queued).toBe(true);
    const projection = await waitForProjection(
      core,
      created.threadId,
      (p) => runStatus(p, second.runId) === "completed",
    );
    expect(projection.thread.title).toBe("from mcp");
    expect(projection.thread.agentId).toBe("acp");
    expect(payload(await call("list_agents"))).toMatchObject({ defaultAgentId: "acp" });
    expect((await call("create_thread", { projectId: project.id, agentId: "nope" })).isError).toBe(
      true,
    );
    expect(
      projection.turnItems.filter((i) => i.type === "assistant_message").map((i) => i.text),
    ).toEqual(["echo: one ", "echo: two "]);
    expect((await call("create_thread", { projectId: "nope" })).isError).toBe(true);
    expect((await call("create_thread", { projectId: project.id, worktree: true })).text).toContain(
      "Git project",
    );
  });
});

describe("MCP for agents", () => {
  async function ask(threadId: string, text: string) {
    const command = messageCommand(threadId, text);
    core.sink.dispatch(command);
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "completed",
    );
    return projection.turnItems.filter((i) => i.type === "assistant_message").at(-1)!.text;
  }

  it("gives the agent a read-only MCP server scoped to its own project", async () => {
    await setup();
    const mine = createThread(core);
    const other = createThread(core);

    const tools = await ask(mine.threadId, "mcp-tools");
    expect(tools).toContain("MCP>200");
    expect(tools).toContain("list_threads");
    expect(tools).not.toContain("send_message");

    const threads = await ask(mine.threadId, "mcp-threads");
    expect(threads).toContain(mine.threadId);
    expect(threads).not.toContain(other.threadId);
  });

  it("does not let the agent use write tools", async () => {
    await setup();
    const { threadId } = createThread(core);
    expect(await ask(threadId, "mcp-send")).toContain('lacks the \\"write\\" scope');
  });

  it("passes plugin MCP servers after zulv's, by the transports the agent takes", async () => {
    await setup(["--mcp-http"], tempDir());
    core.plugins.saveManual({
      serverName: "local-tool",
      server: { type: "stdio", command: process.execPath, args: ["-e", "0"] },
      env: [],
      headers: [],
    });
    core.plugins.saveManual({
      serverName: "events",
      server: { type: "sse", url: "https://events.example.com/sse" },
      env: [],
      headers: [],
    });
    const { threadId, project, cwd } = createThread(core);
    // 没声明 SSE:SSE 的不传
    expect(await ask(threadId, "mcp-list")).toContain("MCP>zulv:http,local_tool:stdio<MCP");
    // 在这个项目里关掉:下一个会话起不再带
    core.plugins.setProject("mcp.local-tool", project.id, false);
    const next = createThread(core, cwd);
    expect(next.project.id).toBe(project.id);
    expect(await ask(next.threadId, "mcp-list")).toContain("MCP>zulv:http<MCP");
  });

  it("passes nothing to an agent that does not declare HTTP MCP support", async () => {
    await setup([]);
    const { threadId } = createThread(core);
    expect(await ask(threadId, "mcp-tools")).toContain("no mcp server was given");
    expect(core.mcp.agentTokenCount()).toBe(0);
  });

  it("revokes the agent's token when the thread is deleted", async () => {
    await setup();
    const { threadId } = createThread(core);
    await ask(threadId, "hello");
    expect(core.mcp.agentTokenCount()).toBe(1);

    core.sink.dispatch({
      type: "thread.delete",
      commandId: id("cmd"),
      threadId,
      discardWorktree: false,
    });
    const deadline = Date.now() + 8000;
    while (core.mcp.agentTokenCount() > 0 && Date.now() < deadline)
      await new Promise((r) => setTimeout(r, 20));

    expect(core.mcp.agentTokenCount()).toBe(0);
  });

  it("revokes the agent's token when its session is closed", async () => {
    await setup();
    const { threadId } = createThread(core);
    await ask(threadId, "hello");
    expect(core.mcp.agentTokenCount()).toBe(1);

    await core.sessions.closeThread(threadId);

    expect(core.mcp.agentTokenCount()).toBe(0);
  });

  describe("pi (registered by the extension zulv loads with -e)", () => {
    async function setupPi(mcp = true) {
      core = startCore({
        dbPath: ":memory:",
        agents: singleAgent(
          fakePiAdapter(process.execPath, [FAKE_PI], tempDir("ade-pi-sessions-"), { mcp }),
        ),
      });
      owner = loadOrCreateToken(core.db);
      server = await startWsServer({
        core,
        token: owner,
        port: 0,
        allowedOrigins: allowedOriginsFor([5173]),
      });
    }

    it("hands pi a direct, project-scoped MCP server and scrubs the token from its environment", async () => {
      await setupPi();
      const mine = createThread(core);
      const other = createThread(core);

      const tools = await ask(mine.threadId, "mcp-tools");
      expect(tools).toMatch(/^MCP>zulv direct env:gone 200 /);
      expect(tools).toContain("list_threads");
      expect(tools).not.toContain("send_message");

      const threads = await ask(mine.threadId, "mcp-threads");
      expect(threads).toContain(mine.threadId);
      expect(threads).not.toContain(other.threadId);
    });

    it("gives nothing when the adapter has no extension, and revokes the token with the session", async () => {
      await setupPi(false);
      const { threadId } = createThread(core);
      expect(await ask(threadId, "mcp-tools")).toContain("no mcp server was given");
      expect(core.mcp.agentTokenCount()).toBe(0);
      await server.close();
      await core.close();

      await setupPi();
      const second = createThread(core);
      await ask(second.threadId, "hello");
      expect(core.mcp.agentTokenCount()).toBe(1);
      await core.sessions.closeThread(second.threadId);
      expect(core.mcp.agentTokenCount()).toBe(0);
    });
  });
});

describe("MCP endpoint: plugin skills", () => {
  it("lists the project's skills in the skill tool and returns a skill with its directory", async () => {
    await setup(["--mcp-http"], tempDir());
    const src = tempDir("ade-plugin-");
    writeFileSync(
      join(src, "plugin.json"),
      JSON.stringify({
        $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json",
        name: "acme",
      }),
    );
    mkdirSync(join(src, "skills/deploy"), { recursive: true });
    writeFileSync(
      join(src, "skills/deploy/SKILL.md"),
      "---\nname: deploy\ndescription: Ship the app to staging.\n---\nRun scripts/ship.sh.\n",
    );
    const { threadId, project } = createThread(core);
    const token = core.mcp.serversFor(threadId, project.id)[0]!.headers[0]!.value.slice(7);
    const list = async () =>
      (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token)).json.result
        .tools as Array<{
        name: string;
        description: string;
      }>;
    expect((await list()).some((tool) => tool.name === "skill")).toBe(false);

    core.plugins.install((await core.plugins.preview({ kind: "directory", path: src })).previewId);
    const tool = (await list()).find((item) => item.name === "skill");
    expect(tool?.description).toContain("- deploy: Ship the app to staging.");
    const result = await call("skill", { name: "deploy" }, token);
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Skill: acme:deploy");
    expect(result.text).toMatch(
      /Base directory for this skill: .*\/store\/acme\/[0-9a-f]+\/skills\/deploy/,
    );
    expect(result.text).toContain("Run scripts/ship.sh.");
    expect((await call("skill", { name: "nope" }, token)).isError).toBe(true);
    // 在这个项目里关掉:工具也不出现了
    core.plugins.setProject("acme", project.id, false);
    expect((await list()).some((item) => item.name === "skill")).toBe(false);
  });
});

describe("MCP endpoint: browser tools", () => {
  /** 这个线程的 agent 令牌(和真正开会话时签发的一样)。 */
  const agentToken = (threadId: string) => {
    const [config] = core.mcp.serversFor(threadId, "p");
    return config!.headers[0]!.value.slice("Bearer ".length);
  };
  const names = async (token: string) =>
    (await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, token)).json.result.tools.map(
      (t: { name: string }) => t.name,
    ) as string[];

  it("shows the browser tools only to agent tokens, and hides them when turned off", async () => {
    await setup();
    const { threadId } = createThread(core);
    const token = agentToken(threadId);
    expect(await names(token)).toContain("browser_snapshot");
    expect(await names(owner)).not.toContain("browser_snapshot");
    updateServerSettings(core.db, { browserAgent: "off" });
    expect(await names(token)).not.toContain("browser_open");
    expect(
      (await call("browser_open", { url: "http://localhost:3000" }, token)).json.error,
    ).toMatchObject({
      code: -32602,
    });
  });

  it("refuses public addresses in local mode and explains when no browser host is open", async () => {
    await setup();
    const { threadId } = createThread(core);
    const token = agentToken(threadId);
    const outside = await call("browser_open", { url: "https://example.com/" }, token);
    expect(outside.isError).toBe(true);
    expect(outside.text).toMatch(/local and private-network/);
    const noHost = await call("browser_open", { url: "localhost:5173" }, token);
    expect(noHost.isError).toBe(true);
    expect(noHost.text).toMatch(/desktop app/);
  });

  it("routes commands to the browser host and returns its answers, images included", async () => {
    await setup();
    const { threadId } = createThread(core);
    const token = agentToken(threadId);
    const host = await TestClient.authed(server.port, owner);
    try {
      const sub = await host.subscribe("subscribeBrowserHost", {
        capabilities: ["screenshot", "input"],
      });
      const answer = async (index: number, result: unknown) => {
        const item = await host.until(() => host.items(sub)[index]);
        await host.request("respondBrowserCommand", { requestId: item.requestId, result });
        return item;
      };

      const opened = call("browser_open", { url: "localhost:5173" }, token);
      const openItem = await answer(0, { url: "http://localhost:5173/", title: "App" });
      expect(openItem).toMatchObject({
        kind: "browserCommand",
        threadId,
        op: "open",
        args: { url: "http://localhost:5173" },
        policy: "local",
      });
      expect(payload(await opened)).toEqual({ url: "http://localhost:5173/", title: "App" });

      const snapshot = call("browser_snapshot", {}, token);
      await answer(1, {
        url: "http://localhost:5173/",
        title: "App",
        snapshot: '- button "Go" [ref=e1]',
      });
      expect((await snapshot).text).toBe(
        'URL: http://localhost:5173/\nTitle: App\n\n- button "Go" [ref=e1]',
      );

      const shot = call("browser_screenshot", {}, token);
      await answer(2, { mimeType: "image/jpeg", data: "AAAA" });
      expect((await shot).json.result.content).toEqual([
        { type: "image", data: "AAAA", mimeType: "image/jpeg" },
      ]);

      const failing = call("browser_click", { ref: "e9" }, token);
      const clickItem = await host.until(() => host.items(sub)[3]);
      await host.request("respondBrowserCommand", {
        requestId: clickItem.requestId,
        error: "Unknown ref e9.",
      });
      expect(await failing).toMatchObject({ isError: true, text: "Unknown ref e9." });
    } finally {
      host.close();
    }
  });
});
