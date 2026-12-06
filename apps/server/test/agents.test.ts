import { afterEach, describe, expect, it } from "vite-plus/test";
import { getAgentModelState, saveSelectedModels } from "../src/agentModels.ts";
import { createAgentRegistry } from "../src/agents.ts";
import { startCore, type Core } from "../src/core.ts";
import { addProject } from "../src/projects.ts";
import { loadProjection } from "../src/projection.ts";
import { getProviderSession } from "../src/providerSessions.ts";
import {
  FAKE_AGENT,
  FAKE_PI,
  ended,
  id,
  messageCommand,
  runStatus,
  tempDir,
  waitForProjection,
} from "./helpers.ts";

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
        piSessionDir: tempDir("ade-pi-sessions-"),
        env: { PATH: "" },
      }),
  });
  cores.push(core);
  return core;
}

const create = (core: Core, projectId: string, agentId?: string, modelId?: string) => {
  const threadId = id("thread");
  core.sink.dispatch({
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId,
    title: "t",
    ...(agentId === undefined ? {} : { agentId }),
    ...(modelId === undefined ? {} : { modelId }),
  });
  return threadId;
};

describe("choosing an agent per thread", () => {
  it("runs two threads on two different agents and keeps each session separate", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const pi = core.agents.save({
      name: "fake pi",
      kind: "pi",
      command: `${process.execPath} ${FAKE_PI}`,
    });

    const acpThread = create(core, project.id, "demo");
    const piThread = create(core, project.id, pi.id);
    for (const threadId of [acpThread, piThread]) {
      const command = messageCommand(threadId, "hello");
      core.sink.dispatch(command);
      const projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("completed");
      expect(projection.turnItems.at(-1)!.text).toBe("echo: hello ");
    }

    // 装好的自定义 agent 成了默认(第一个可用的非 demo)
    expect(core.agents.list().defaultAgentId).toBe(pi.id);
    expect(getProviderSession(core.db, acpThread, "demo")).not.toBeNull();
    expect(getProviderSession(core.db, acpThread, pi.id)).toBeNull();
    expect(getProviderSession(core.db, piThread, pi.id)).not.toBeNull();
  });

  it("locks the agent on the thread, and rejects an unknown agent", () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const threadId = create(core, project.id);
    expect(() => create(core, project.id, "nope")).toThrow(/Unknown agent/);
    expect(core.agents.list().agents.map((agent) => agent.id)).toContain("demo");
    const row = core.db
      .prepare("SELECT payload_json FROM projection_threads WHERE thread_id = ?")
      .get(threadId) as { payload_json: string };
    expect(JSON.parse(row.payload_json)).toMatchObject({ agentId: "demo" });
  });

  it("fails a run with run.agentMissing once the agent has been removed", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const { id: agentId } = core.agents.save({
      name: "temp",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    });
    const threadId = create(core, project.id, agentId);
    core.agents.remove(agentId);

    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    const projection = await waitForProjection(core, threadId, ended);
    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.turnItems.find((item) => item.type === "error")?.message).toEqual({
      key: "run.agentMissing",
      params: { agent: agentId },
    });
  });
});

describe("choosing a model per thread", () => {
  const reply = async (core: Core, threadId: string) => {
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    const projection = await waitForProjection(core, threadId, ended);
    return { projection, status: runStatus(projection, command.runId) };
  };

  const savedAgent = (core: Core, kind: "acp" | "pi", command: string) =>
    core.agents.save({ name: `fake ${kind}`, kind, command }).id;

  it("lists what an ACP agent offers, and runs a thread on the chosen model", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());

    const { fetched } = await core.fetchAgentModels("demo");
    expect(fetched).toMatchObject({
      models: [
        { id: "fake-fast", name: "Fake Fast", description: "cheap" },
        { id: "fake-smart", name: "Fake Smart" },
      ],
      currentId: "fake-fast",
    });

    const threadId = create(core, project.id, "demo", "fake-smart");
    const { projection, status } = await reply(core, threadId);
    expect(status).toBe("completed");
    expect(projection.thread.modelId).toBe("fake-smart");
    expect(projection.turnItems.at(-1)!.text).toBe("echo[fake-smart]: hello ");

    const plain = await reply(core, create(core, project.id, "demo"));
    expect(plain.projection.thread.modelId).toBeUndefined();
    expect(plain.projection.turnItems.at(-1)!.text).toBe("echo: hello ");
  });

  it("understands the older `models` state and session/set_model", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --legacy-models`);

    expect((await core.fetchAgentModels(agentId)).fetched?.models.map((model) => model.id)).toEqual(
      ["fake-fast", "fake-smart"],
    );
    const { projection } = await reply(core, create(core, project.id, agentId, "fake-smart"));
    expect(projection.turnItems.at(-1)!.text).toBe("echo[fake-smart]: hello ");
  });

  it("lists and selects pi models as provider/id", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "pi", `${process.execPath} ${FAKE_PI}`);

    expect((await core.fetchAgentModels(agentId)).fetched).toMatchObject({
      models: [
        { id: "fake/fast", name: "Fake Fast", description: "fake" },
        { id: "fake/smart", name: "Fake Smart", description: "fake" },
      ],
      currentId: "fake/fast",
    });
    const { projection } = await reply(core, create(core, project.id, agentId, "fake/smart"));
    expect(projection.turnItems.at(-1)!.text).toBe("echo[fake/smart]: hello ");
  });

  it("fails the run when the agent refuses the model, and reports an agent that offers none", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());

    const refused = await reply(core, create(core, project.id, "demo", "nope"));
    expect(refused.status).toBe("failed");
    expect(refused.projection.turnItems.find((item) => item.type === "error")?.text).toMatch(
      /unknown model nope/,
    );

    const bare = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --no-models`);
    expect((await core.fetchAgentModels(bare)).fetched).toMatchObject({
      models: [],
      currentId: null,
    });
    expect((await reply(core, create(core, project.id, bare, "fake-smart"))).status).toBe("failed");
  });

  it("keeps the fetched list and the user's picks apart, and only offers the picks", async () => {
    const core = start();
    const offered = () => core.agents.list().agents.find((agent) => agent.id === "demo")!.models;
    expect(getAgentModelState(core.db, "demo")).toEqual({ fetched: null, selected: [] });
    expect(offered()).toEqual([]);

    await core.fetchAgentModels("demo");
    // 读取不会替用户选
    expect(offered()).toEqual([]);

    saveSelectedModels(core.db, "demo", [
      { id: "fake-smart", name: "Fake Smart" },
      { id: "my-custom", name: "  ", description: " mine " },
      { id: "fake-smart", name: "dup" },
    ]);
    expect(offered()).toEqual([
      { id: "fake-smart", name: "Fake Smart" },
      { id: "my-custom", name: "my-custom", description: "mine" },
    ]);

    // 再读一次:清单更新,用户挑的保持不变
    const again = await core.fetchAgentModels("demo");
    expect(again.selected.map((model) => model.id)).toEqual(["fake-smart", "my-custom"]);
    expect(() => saveSelectedModels(core.db, "demo", [{ id: " ", name: "x" }])).toThrow(
      /Invalid model/,
    );
  });

  it("forgets the models of a removed agent", async () => {
    const core = start();
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT}`);
    await core.fetchAgentModels(agentId);
    saveSelectedModels(core.db, agentId, [{ id: "fake-fast", name: "Fake Fast" }]);
    core.agents.remove(agentId);
    expect(getAgentModelState(core.db, agentId)).toEqual({ fetched: null, selected: [] });
  });

  it("rejects when an agent cannot be read, and leaves what was stored alone", async () => {
    const core = start();
    await core.fetchAgentModels("demo");
    saveSelectedModels(core.db, "demo", [{ id: "fake-smart", name: "Fake Smart" }]);
    const bad = savedAgent(core, "acp", "/nonexistent/agent");
    await expect(core.fetchAgentModels(bad)).rejects.toThrow();
    await expect(core.fetchAgentModels("nope")).rejects.toThrow(/Unknown agent/);
    expect(getAgentModelState(core.db, bad)).toEqual({ fetched: null, selected: [] });
    expect(getAgentModelState(core.db, "demo").selected).toHaveLength(1);
  });

  const setModel = (core: Core, threadId: string, modelId: string) =>
    core.sink.dispatch({ type: "thread.setModel", commandId: id("cmd"), threadId, modelId });

  const lastText = async (core: Core, threadId: string) => {
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    const projection = await waitForProjection(core, threadId, ended);
    return {
      status: runStatus(projection, command.runId),
      text: projection.turnItems.findLast((item) => item.type === "assistant_message")?.text,
      projection,
    };
  };

  it("switches a live session to the new model from the next run on", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const threadId = create(core, project.id, "demo");

    expect((await lastText(core, threadId)).text).toBe("echo: hello ");
    setModel(core, threadId, "fake-smart");
    const smart = await lastText(core, threadId);
    expect(smart.projection.thread.modelId).toBe("fake-smart");
    expect(smart.text).toBe("echo[fake-smart]: hello ");
    // 同一个会话进程,不是重开的
    expect(core.sessions.count()).toBe(1);

    setModel(core, threadId, "fake-fast");
    expect((await lastText(core, threadId)).text).toBe("echo: hello ");
  });

  it("switches pi and legacy ACP sessions too", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const pi = savedAgent(core, "pi", `${process.execPath} ${FAKE_PI}`);
    const legacy = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --legacy-models`);
    for (const [agentId, modelId, tag] of [
      [pi, "fake/smart", "[fake/smart]"],
      [legacy, "fake-smart", "[fake-smart]"],
    ] as const) {
      const threadId = create(core, project.id, agentId);
      expect((await lastText(core, threadId)).text).toBe("echo: hello ");
      setModel(core, threadId, modelId);
      expect((await lastText(core, threadId)).text).toBe(`echo${tag}: hello `);
    }
  });

  it("fails the run when the agent refuses the new model, and recovers with another", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const threadId = create(core, project.id, "demo");
    await lastText(core, threadId);

    setModel(core, threadId, "nope");
    const refused = await lastText(core, threadId);
    expect(refused.status).toBe("failed");
    expect(refused.projection.turnItems.find((item) => item.type === "error")?.text).toMatch(
      /unknown model nope/,
    );

    setModel(core, threadId, "fake-smart");
    expect((await lastText(core, threadId)).text).toBe("echo[fake-smart]: hello ");
  });

  it("rejects a blank model and an unknown thread, and ignores setting the same model", () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const threadId = create(core, project.id, "demo", "fake-smart");
    expect(() => setModel(core, threadId, "  ")).toThrow(/Invalid model/);
    expect(() => setModel(core, "missing", "x")).toThrow(/Unknown thread/);
    const before = core.sink.dispatch({
      type: "thread.setModel",
      commandId: id("cmd"),
      threadId,
      modelId: "fake-smart",
    });
    expect(before.sequence).toBeGreaterThan(0);
  });
});

describe("switching the agent of a thread", () => {
  const setAgent = (core: Core, threadId: string, agentId: string, modelId?: string) =>
    core.sink.dispatch({
      type: "thread.setAgent",
      commandId: id("cmd"),
      threadId,
      agentId,
      ...(modelId === undefined ? {} : { modelId }),
    });

  const send = async (core: Core, threadId: string) => {
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    const projection = await waitForProjection(core, threadId, ended);
    return {
      status: runStatus(projection, command.runId),
      text: projection.turnItems.findLast((item) => item.type === "assistant_message")?.text,
      notices: projection.turnItems
        .filter((item) => item.type === "notice")
        .map((item) => item.message?.key),
      projection,
    };
  };

  it("runs the next turn on the new agent, and picks the old session back up when switching back", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const pi = core.agents.save({
      name: "fake pi",
      kind: "pi",
      command: `${process.execPath} ${FAKE_PI}`,
    });
    const threadId = create(core, project.id, "demo");

    expect((await send(core, threadId)).text).toBe("echo: hello ");
    setAgent(core, threadId, pi.id);
    const onPi = await send(core, threadId);
    expect(onPi.projection.thread.agentId).toBe(pi.id);
    // 新 agent 是全新的会话,不记得此前的对话
    expect(onPi.text).toBe("echo: hello ");
    expect(onPi.notices).toEqual(["session.fresh"]);
    expect(core.sessions.count()).toBe(1);
    expect(getProviderSession(core.db, threadId, "demo")).not.toBeNull();
    expect(getProviderSession(core.db, threadId, pi.id)).not.toBeNull();

    setAgent(core, threadId, "demo");
    const back = await send(core, threadId);
    expect(back.projection.thread.agentId).toBe("demo");
    expect(back.text).toBe("echo[resumed]: hello ");
    expect(back.notices).toEqual(["session.fresh", "session.resumed"]);
    expect(core.sessions.count()).toBe(1);
  });

  it("drops the model when the agent changes, unless a new one is given", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const pi = core.agents.save({
      name: "fake pi",
      kind: "pi",
      command: `${process.execPath} ${FAKE_PI}`,
    });
    const threadId = create(core, project.id, "demo", "fake-smart");

    setAgent(core, threadId, pi.id);
    expect(loadProjection(core.db, threadId)?.thread.modelId).toBeUndefined();
    setAgent(core, threadId, "demo", "fake-smart");
    expect(loadProjection(core.db, threadId)?.thread.modelId).toBe("fake-smart");
    expect((await send(core, threadId)).text).toBe("echo[fake-smart]: hello ");

    // 同一个 agent、没给模型:什么都不变
    setAgent(core, threadId, "demo");
    expect(loadProjection(core.db, threadId)?.thread.modelId).toBe("fake-smart");
  });

  it("rejects an unknown agent and a switch while a run is in progress", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const threadId = create(core, project.id, "demo");
    expect(() => setAgent(core, threadId, "nope")).toThrow(/Unknown agent/);

    core.sink.dispatch(messageCommand(threadId, "hang"));
    await waitForProjection(core, threadId, (p) => p.runs.some((run) => run.status === "running"));
    expect(() => setAgent(core, threadId, "pi")).toThrow(/Stop the run first/);
  });

  it("lets a thread whose agent was removed move to another one", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const { id: agentId } = core.agents.save({
      name: "temp",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT}`,
    });
    const threadId = create(core, project.id, agentId);
    core.agents.remove(agentId);

    setAgent(core, threadId, "demo");
    expect((await send(core, threadId)).status).toBe("completed");
  });
});
