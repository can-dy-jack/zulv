import { afterEach, describe, expect, it } from "vite-plus/test";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { startCore, type Core } from "../src/core.ts";
import { addProject } from "../src/workspace/projects.ts";
import { FAKE_AGENT, ended, id, messageCommand, tempDir, waitForProjection } from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start() {
  const core = startCore({
    dbPath: ":memory:",
    agents: (db) =>
      createAgentRegistry({
        db,
        fakeAgentCommand: [process.execPath, FAKE_AGENT],
        env: { PATH: "" },
      }),
  });
  cores.push(core);
  const project = addProject(core.db, tempDir());
  const agentId = core.agents.save({
    name: "fake",
    kind: "acp",
    command: `${process.execPath} ${FAKE_AGENT} --effort --ultracode`,
  }).id;
  return { core, projectId: project.id, agentId };
}

const create = (
  setup: ReturnType<typeof start>,
  options: { modelId?: string; thinkingLevel?: string; ultracode?: boolean } = {},
) => {
  const threadId = id("thread");
  setup.core.sink.dispatch({
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId: setup.projectId,
    title: "t",
    agentId: setup.agentId,
    ...options,
  });
  return threadId;
};

const reply = async (core: Core, threadId: string) => {
  core.sink.dispatch(messageCommand(threadId, "hello"));
  const projection = await waitForProjection(core, threadId, ended);
  return {
    text: projection.turnItems.findLast((item) => item.type === "assistant_message")?.text,
    notices: projection.turnItems.filter((item) => item.type === "notice"),
    projection,
  };
};

const setUltracode = (core: Core, threadId: string, ultracode: boolean) =>
  core.sink.dispatch({ type: "thread.setUltracode", commandId: id("cmd"), threadId, ultracode });

describe("Ultracode per thread", () => {
  it("learns which models can turn it on once the session has told its commands", async () => {
    const setup = start();
    const smart = create(setup, { modelId: "fake-smart" });
    await reply(setup.core, smart);
    const fast = create(setup, { modelId: "fake-fast" });
    await reply(setup.core, fast);
    const models = (await setup.core.fetchAgentModels(setup.agentId)).fetched?.models;
    expect(models?.find((model) => model.id === "fake-smart")?.capabilities?.ultracode).toBe(true);
    // fake-fast 没有 xhigh 档:不能开
    expect(models?.find((model) => model.id === "fake-fast")?.capabilities?.ultracode).toBe(false);
  });

  it("turns it on when the thread asks for it and off again for the next run, in the same session", async () => {
    const setup = start();
    const threadId = create(setup, { modelId: "fake-smart", ultracode: true });
    expect((await reply(setup.core, threadId)).text).toBe("echo[fake-smart]<ultracode>: hello ");

    setUltracode(setup.core, threadId, false);
    const off = await reply(setup.core, threadId);
    expect(off.text).toBe("echo[fake-smart]: hello ");
    expect(off.projection.thread.ultracode).toBe(false);
    expect(setup.core.sessions.count()).toBe(1);

    setUltracode(setup.core, threadId, true);
    expect((await reply(setup.core, threadId)).text).toBe("echo[fake-smart]<ultracode>: hello ");
  });

  it("applies it again after the thinking level changes (the agent turns it off on its own)", async () => {
    const setup = start();
    const threadId = create(setup, {
      modelId: "fake-smart",
      thinkingLevel: "high",
      ultracode: true,
    });
    expect((await reply(setup.core, threadId)).text).toBe(
      "echo[fake-smart]{high}<ultracode>: hello ",
    );
    setup.core.sink.dispatch({
      type: "thread.setThinkingLevel",
      commandId: id("cmd"),
      threadId,
      thinkingLevel: "max",
    });
    expect((await reply(setup.core, threadId)).text).toBe(
      "echo[fake-smart]{max}<ultracode>: hello ",
    );
  });

  it("does nothing on a model that cannot turn it on, and does not fail the run", async () => {
    const setup = start();
    const threadId = create(setup, { ultracode: true });
    const result = await reply(setup.core, threadId);
    expect(result.text).toBe("echo: hello ");
    expect(result.notices).toHaveLength(0);
    expect(result.projection.runs.at(-1)?.status).toBe("completed");
  });

  it("leaves the agent alone when the thread never chose", async () => {
    const setup = start();
    const threadId = create(setup, { modelId: "fake-smart" });
    const result = await reply(setup.core, threadId);
    expect(result.projection.thread.ultracode).toBeUndefined();
    expect(result.text).toBe("echo[fake-smart]: hello ");
  });

  it("ignores a repeated setting and drops the choice when the thread changes agent", async () => {
    const setup = start();
    const threadId = create(setup, { modelId: "fake-smart", ultracode: true });
    const before = setup.core.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE thread_id = ?")
      .get(threadId) as { n: number };
    setUltracode(setup.core, threadId, true);
    const after = setup.core.db
      .prepare("SELECT COUNT(*) AS n FROM events WHERE thread_id = ?")
      .get(threadId) as { n: number };
    expect(after.n).toBe(before.n);

    setup.core.sink.dispatch({
      type: "thread.setAgent",
      commandId: id("cmd"),
      threadId,
      agentId: "demo",
    });
    const result = await reply(setup.core, threadId);
    expect(result.projection.thread.ultracode).toBeUndefined();
  });
});
