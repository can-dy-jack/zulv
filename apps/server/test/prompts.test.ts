import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { PromptItem } from "@zulv/contracts";
import { loadOrCreateToken } from "../src/api/auth.ts";
import { allowedOriginsFor } from "../src/api/origin.ts";
import { startWsServer, type WsServer } from "../src/api/ws.ts";
import { startCore, type Core } from "../src/core.ts";
import { fakeAgentAdapter, singleAgent, tempDir } from "./helpers.ts";
import { TestClient } from "./wsClient.ts";

let core: Core;
let server: WsServer;
let token: string;
const clients: TestClient[] = [];

async function setup() {
  core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter()),
    worktreeRoot: tempDir("ade-wt-root-"),
    scratchRoot: join(tempDir("ade-scratch-"), "scratch"),
    terminals: { shell: "/bin/sh", shellArgs: [] },
  });
  token = loadOrCreateToken(core.db);
  server = await startWsServer({
    core,
    token,
    port: 0,
    allowedOrigins: allowedOriginsFor([5173]),
  });
}

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  await server?.close();
  await core?.close();
});

describe("prompts RPC", () => {
  it("supports full CRUD and usage tracking over WebSocket RPC", async () => {
    await setup();
    const owner = await TestClient.authed(server.port, token);
    clients.push(owner);

    expect(await owner.request("listPrompts")).toEqual([]);

    const created = (await owner.request("createPrompt", {
      title: "Code review",
      content: "Check correctness and edge cases.",
      groupName: "Engineering",
      tags: ["review", "ts"],
    })) as PromptItem;
    expect(created.title).toBe("Code review");
    expect(created.groupName).toBe("Engineering");
    expect(created.tags).toEqual(["review", "ts"]);
    expect(created.pinned).toBe(false);

    const updated = (await owner.request("updatePrompt", {
      id: created.id,
      pinned: true,
      tags: ["review", "security"],
      content: "Check correctness, security, and edge cases.",
    })) as PromptItem;
    expect(updated.pinned).toBe(true);
    expect(updated.tags).toEqual(["review", "security"]);
    expect(updated.content).toContain("security");

    expect(await owner.request("renamePromptGroup", { from: "Engineering", to: "Code" })).toEqual({
      updated: 1,
    });
    expect(((await owner.request("listPrompts")) as PromptItem[])[0]?.groupName).toBe("Code");

    expect(await owner.request("clearPromptGroup", { name: "Code" })).toEqual({ updated: 1 });
    expect(((await owner.request("listPrompts")) as PromptItem[])[0]?.groupName).toBe("");

    const used = (await owner.request("recordPromptUse", { id: created.id })) as PromptItem;
    expect(used.useCount).toBe(1);
    expect(used.lastUsedAt).not.toBeNull();

    const listed = (await owner.request("listPrompts")) as PromptItem[];
    expect(listed).toHaveLength(1);
    expect(listed[0]?.id).toBe(created.id);

    await expect(
      owner.request("updatePrompt", { id: "missing", title: "x" }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(owner.request("createPrompt", { content: "   " })).rejects.toMatchObject({
      code: "invalid",
    });

    await owner.request("deletePrompt", { id: created.id });
    expect(await owner.request("listPrompts")).toEqual([]);
  });

  it("allows read-only clients to list prompts but rejects mutations", async () => {
    await setup();
    const owner = await TestClient.authed(server.port, token);
    clients.push(owner);
    const created = (await owner.request("createPrompt", {
      content: "Read-only visible",
    })) as PromptItem;

    const pairing = (await owner.request("createPairing", {
      label: "viewer",
      scopes: ["read"],
    })) as { readonly code: string };
    const viewer = await TestClient.open(server.port);
    clients.push(viewer);
    await viewer.request("hello", { pairing: pairing.code });

    const listed = (await viewer.request("listPrompts")) as PromptItem[];
    expect(listed.map((item) => item.id)).toEqual([created.id]);

    await expect(viewer.request("createPrompt", { content: "nope" })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      viewer.request("updatePrompt", { id: created.id, pinned: true }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(viewer.request("deletePrompt", { id: created.id })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(viewer.request("recordPromptUse", { id: created.id })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(viewer.request("renamePromptGroup", { from: "A", to: "B" })).rejects.toMatchObject(
      { code: "forbidden" },
    );
    await expect(viewer.request("clearPromptGroup", { name: "A" })).rejects.toMatchObject({
      code: "forbidden",
    });
  });
});
