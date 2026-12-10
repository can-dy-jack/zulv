import type { ProviderAdapter } from "@zulv/provider-core/server/adapter";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { getProviderSession } from "../src/provider/providerSessions.ts";
import {
  FAKE_AGENT,
  createThread,
  fakeAgentAdapter,
  fakePiAdapter,
  messageCommand,
  runStatus,
  tempDir,
  waitForProjection,
  singleAgent,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(dbPath: string, adapter: ProviderAdapter, agentId?: string) {
  const core = startCore({ dbPath, agents: singleAgent(adapter, agentId) });
  cores.push(core);
  return core;
}

const newDb = () => join(tempDir("ade-db-"), "ade.sqlite");

/** 在 core 里发一条消息并等它完成,返回完成后的投影。 */
async function say(core: Core, threadId: string, text: string) {
  const command = messageCommand(threadId, text);
  core.sink.dispatch(command);
  return waitForProjection(core, threadId, (p) => runStatus(p, command.runId) === "completed");
}

const notices = (p: { turnItems: ReadonlyArray<{ type: string; text: string }> }) =>
  p.turnItems.filter((i) => i.type === "notice").map((i) => i.text);

describe("session resume (ACP)", () => {
  it("stores the provider session id and says nothing on the very first message", async () => {
    const core = start(newDb(), fakeAgentAdapter());
    const { threadId } = createThread(core);

    const projection = await say(core, threadId, "hello");

    expect(getProviderSession(core.db, threadId, "acp")).toBe("s1");
    expect(notices(projection)).toEqual([]);
    expect(projection.turnItems.at(-1)!.text).toBe("echo: hello ");
  });

  it("resumes the agent's conversation after a server restart", async () => {
    const dbPath = newDb();
    const first = start(dbPath, fakeAgentAdapter());
    const { threadId } = createThread(first);
    await say(first, threadId, "hello");
    await first.close();

    const second = start(dbPath, fakeAgentAdapter());
    const projection = await say(second, threadId, "again");

    expect(projection.turnItems.at(-1)!.text).toBe("echo[resumed]: again ");
    expect(notices(projection)).toEqual(["Resumed the previous provider session."]);
    expect(projection.turnItems.find((item) => item.type === "notice")?.message).toEqual({
      key: "session.resumed",
    });
  });

  it("ignores the history the agent replays while loading", async () => {
    const dbPath = newDb();
    const first = start(dbPath, fakeAgentAdapter());
    const { threadId } = createThread(first);
    await say(first, threadId, "hello");
    await first.close();

    const projection = await say(start(dbPath, fakeAgentAdapter()), threadId, "again");

    expect(projection.turnItems.some((i) => i.text.includes("OLD HISTORY"))).toBe(false);
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
  });

  it("starts a new session, and says so, when the agent cannot load sessions", async () => {
    const dbPath = newDb();
    const first = start(dbPath, fakeAgentAdapter());
    const { threadId } = createThread(first);
    await say(first, threadId, "hello");
    await first.close();

    const projection = await say(
      start(dbPath, fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--no-load"])),
      threadId,
      "again",
    );

    // 新会话不记得此前的对话:把此前的对话作为上下文随这条消息交给它
    expect(projection.turnItems.at(-1)!.text).toMatch(
      /^echo: Context handoff[\s\S]*User: hello\n\nAssistant: echo: hello[\s\S]*User message:\nagain $/,
    );
    expect(notices(projection)).toEqual([
      "Started a new provider session and handed it the earlier conversation as context.",
    ]);
  });

  it("falls back to a new session when loading fails", async () => {
    const dbPath = newDb();
    const first = start(dbPath, fakeAgentAdapter());
    const { threadId } = createThread(first);
    await say(first, threadId, "hello");
    await first.close();

    const core = start(dbPath, fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--fail-load"]));
    const projection = await say(core, threadId, "again");

    // 新会话不记得此前的对话:把此前的对话作为上下文随这条消息交给它
    expect(projection.turnItems.at(-1)!.text).toMatch(
      /^echo: Context handoff[\s\S]*User: hello\n\nAssistant: echo: hello[\s\S]*User message:\nagain $/,
    );
    expect(notices(projection)).toEqual([
      "Started a new provider session and handed it the earlier conversation as context.",
    ]);
    expect(getProviderSession(core.db, threadId, "acp")).toBe("s1");
  });

  it("fails the run when the thread's agent no longer exists", async () => {
    const dbPath = newDb();
    const first = start(dbPath, fakeAgentAdapter());
    const { threadId } = createThread(first);
    await say(first, threadId, "hello");
    await first.close();

    const core = start(dbPath, fakePiAdapter());
    const command = messageCommand(threadId, "again");
    core.sink.dispatch(command);
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "failed",
    );
    expect(projection.runs.at(-1)!.error).toBe('The provider "acp" no longer exists.');
    expect(getProviderSession(core.db, threadId, "acp")).toBe("s1");
  });

  it("resumes a legacy thread (no agent id) from the old adapter-id namespace", async () => {
    const dbPath = newDb();
    const first = start(dbPath, fakeAgentAdapter());
    const { threadId } = createThread(first);
    await say(first, threadId, "hello");
    first.db
      .prepare(
        "UPDATE projection_threads SET payload_json = json_remove(payload_json, '$.agentId') WHERE thread_id = ?",
      )
      .run(threadId);
    await first.close();

    // 默认 agent 换了名字,旧线程的会话 id 仍在适配器 id("acp")命名空间下
    const core = start(dbPath, fakeAgentAdapter(), "renamed");
    const projection = await say(core, threadId, "again");
    expect(notices(projection)).toEqual(["Resumed the previous provider session."]);
    expect(getProviderSession(core.db, threadId, "renamed")).toBe("s1");
  });
});

describe("session resume (pi)", () => {
  it("reopens the same pi session by id after a server restart", async () => {
    const dbPath = newDb();
    const sessionDir = tempDir("ade-pi-sessions-");
    const first = start(dbPath, fakePiAdapter(process.execPath, undefined, sessionDir));
    const { threadId } = createThread(first);
    const initial = await say(first, threadId, "hello");
    expect(notices(initial)).toEqual([]);
    expect(getProviderSession(first.db, threadId, "pi")).toBe(`zulv-${threadId}`);
    await first.close();

    const projection = await say(
      start(dbPath, fakePiAdapter(process.execPath, undefined, sessionDir)),
      threadId,
      "again",
    );

    expect(projection.turnItems.at(-1)!.text).toBe("echo[resumed]: again ");
    expect(notices(projection)).toEqual(["Resumed the previous provider session."]);
  });

  it("starts a new session when pi has no history for the id", async () => {
    const dbPath = newDb();
    const first = start(dbPath, fakePiAdapter());
    const { threadId } = createThread(first);
    await say(first, threadId, "hello");
    await first.close();

    // 会话目录换了,pi 里没有这个 id 的历史
    const projection = await say(start(dbPath, fakePiAdapter()), threadId, "again");

    // 新会话不记得此前的对话:把此前的对话作为上下文随这条消息交给它
    expect(projection.turnItems.at(-1)!.text).toMatch(
      /^echo: Context handoff[\s\S]*User: hello\n\nAssistant: echo: hello[\s\S]*User message:\nagain $/,
    );
    expect(notices(projection)).toEqual([
      "Started a new provider session and handed it the earlier conversation as context.",
    ]);
  });
});
