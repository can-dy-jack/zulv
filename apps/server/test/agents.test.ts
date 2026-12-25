import { chmodSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished } from "vite-plus/test";
import {
  getAgentModelState,
  setModelFavorite,
  updateAgentModels,
} from "../src/agents/agentModels.ts";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { startCore, type Core } from "../src/core.ts";
import { openDatabase } from "../src/persistence/db.ts";
import { addProject } from "../src/workspace/projects.ts";
import { loadProjection } from "../src/orchestration/projection.ts";
import { getProviderSession, getSyncedRunOrdinal } from "../src/provider/providerSessions.ts";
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

const savedAgent = (core: Core, kind: "acp" | "pi", command: string) =>
  core.agents.save({ name: `fake ${kind}`, kind, command }).id;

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

  it("waits for a model option the agent announces after session/new (kiro-cli cold catalog)", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    // session/new 不带 model 配置项,稍后才补;session/set_model 会报错,所以只能等它来了再用 set_config_option
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --late-models`);

    const { projection, status } = await reply(
      core,
      create(core, project.id, agentId, "fake-smart"),
    );
    expect(status).toBe("completed");
    expect(projection.turnItems.at(-1)!.text).toBe("echo[fake-smart]: hello ");
  });

  it("lists and selects pi models as provider/id", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "pi", `${process.execPath} ${FAKE_PI}`);

    expect((await core.fetchAgentModels(agentId)).fetched).toMatchObject({
      models: [
        { id: "fake/fast", name: "Fake Fast" },
        { id: "fake/smart", name: "Fake Smart" },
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

  const EMPTY = { fetched: null, hidden: [], custom: [], favorites: [], order: [] };

  it("offers the fetched models minus the hidden ones plus the custom ones", async () => {
    const core = start();
    const demo = () => core.agents.list().agents.find((agent) => agent.id === "demo")!;
    const offered = () => demo().models.map((model) => model.id);
    expect(getAgentModelState(core.db, "demo")).toEqual(EMPTY);
    expect(offered()).toEqual([]);

    await core.fetchAgentModels("demo");
    // 读到的模型默认就在选择器里
    expect(offered()).toEqual(["fake-fast", "fake-smart"]);

    updateAgentModels(core.db, "demo", {
      hidden: ["fake-fast"],
      custom: [
        { id: "my-custom", name: "  ", description: " mine " },
        { id: "my-custom", name: "dup" },
      ],
    });
    expect(demo().models).toEqual([
      { id: "fake-smart", name: "Fake Smart" },
      { id: "my-custom", name: "my-custom", description: "mine" },
    ]);

    // 收藏只保留选择器里还有的
    setModelFavorite(core.db, "demo", "my-custom", true);
    setModelFavorite(core.db, "demo", "fake-fast", true);
    expect(demo().favoriteModels).toEqual(["my-custom"]);
    setModelFavorite(core.db, "demo", "my-custom", false);
    expect(getAgentModelState(core.db, "demo").favorites).toEqual(["fake-fast"]);

    // 手动排序:排过的在前,没排过的跟在后面;不在选择器里的 id 不影响
    updateAgentModels(core.db, "demo", { order: ["my-custom", "gone", "fake-smart"] });
    expect(demo().models.map((model) => model.id)).toEqual(["my-custom", "fake-smart"]);
    updateAgentModels(core.db, "demo", { order: [] });
    expect(demo().models.map((model) => model.id)).toEqual(["fake-smart", "my-custom"]);
    updateAgentModels(core.db, "demo", { order: ["my-custom", "fake-smart"] });

    // 再读一次:清单更新,隐藏、手动添加、收藏、顺序都不变
    const again = await core.fetchAgentModels("demo");
    expect(again).toMatchObject({
      hidden: ["fake-fast"],
      custom: [{ id: "my-custom" }],
      favorites: ["fake-fast"],
      order: ["my-custom", "fake-smart"],
    });
    expect(() => updateAgentModels(core.db, "demo", { custom: [{ id: " ", name: "x" }] })).toThrow(
      /Invalid model/,
    );
    expect(() => updateAgentModels(core.db, "demo", { hidden: [""] })).toThrow(/Invalid model/);
  });

  it("forgets the models of a removed agent", async () => {
    const core = start();
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT}`);
    await core.fetchAgentModels(agentId);
    updateAgentModels(core.db, agentId, { hidden: ["fake-fast"] });
    core.agents.remove(agentId);
    expect(getAgentModelState(core.db, agentId)).toEqual(EMPTY);
  });

  it("rejects when an agent cannot be read, and leaves what was stored alone", async () => {
    const core = start();
    await core.fetchAgentModels("demo");
    updateAgentModels(core.db, "demo", { hidden: ["fake-smart"] });
    const bad = savedAgent(core, "acp", "/nonexistent/agent");
    await expect(core.fetchAgentModels(bad)).rejects.toThrow();
    await expect(core.fetchAgentModels("nope")).rejects.toThrow(/Unknown agent/);
    expect(getAgentModelState(core.db, bad)).toEqual(EMPTY);
    expect(getAgentModelState(core.db, "demo").hidden).toEqual(["fake-smart"]);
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

  it("runs the next turn on the new agent and hands it the earlier conversation", async () => {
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
    // 换了 agent:旧会话的记录保留,切回时接回(demo 接不回,见下面)
    expect(getProviderSession(core.db, threadId, "demo")).not.toBeNull();
    const onPi = await send(core, threadId);
    expect(onPi.projection.thread.agentId).toBe(pi.id);
    // 新会话不是接回的,此前的对话作为上下文随消息交给它
    expect(onPi.text).toMatch(/^echo: Context handoff/);
    expect(onPi.text).toContain("User: hello\n\nAssistant: echo: hello");
    expect(onPi.text).toMatch(/User message:\nhello $/);
    expect(onPi.notices).toEqual(["session.handoff"]);
    expect(core.sessions.count()).toBe(1);
    expect(getProviderSession(core.db, threadId, pi.id)).not.toBeNull();

    // 下一条消息在同一个会话里继续,不再重复交接
    expect((await send(core, threadId)).text).toBe("echo: hello ");

    // 换回来:接回 demo 原来的会话,只补发它没参与的、在 pi 上的那几轮
    setAgent(core, threadId, "demo");
    const back = await send(core, threadId);
    expect(back.projection.thread.agentId).toBe("demo");
    expect(back.text).toMatch(/^echo\[resumed\]: Context handoff: since your last turn/);
    expect(back.text).toContain("Assistant: echo: Context handoff");
    expect(back.notices).toEqual(["session.handoff", "session.handoffDelta"]);
    expect(core.sessions.count()).toBe(1);
  });

  it("still marks the handoff when a rewound turn runs on another provider", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const pi = core.agents.save({
      name: "fake pi",
      kind: "pi",
      command: `${process.execPath} ${FAKE_PI}`,
    });
    const threadId = create(core, project.id, "demo");
    await send(core, threadId);
    const second = await send(core, threadId);
    setAgent(core, threadId, pi.id);

    // 回退到第二轮,这一轮改在 pi 上跑:换了 Provider,照常提示交接
    const fromRunId = second.projection.runs.at(-1)!.id;
    const runId = id("run");
    core.sink.dispatch({
      type: "thread.rewind",
      commandId: id("cmd"),
      threadId,
      fromRunId,
      runId,
      itemId: id("item"),
    });
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => p.runs.some((r) => r.id === runId) && ended(p),
    );
    expect(
      projection.turnItems
        .filter((item) => item.runId === runId && item.type === "notice")
        .map((item) => item.message?.key),
    ).toEqual(["session.handoff"]);
  });

  it("resumes the earlier session when switching back, handing it only the turns it missed", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const launch = `${process.execPath} ${FAKE_AGENT}`;
    const a = core.agents.save({ name: "fake a", kind: "acp", command: launch }).id;
    const b = core.agents.save({ name: "fake b", kind: "acp", command: launch }).id;
    const threadId = create(core, project.id, a);
    const say = async (text: string) => {
      core.sink.dispatch(messageCommand(threadId, text));
      const projection = await waitForProjection(core, threadId, ended);
      return {
        text: projection.turnItems.findLast((item) => item.type === "assistant_message")?.text,
        notices: projection.turnItems
          .filter((item) => item.type === "notice")
          .map((item) => item.message?.key),
      };
    };

    await say("one");
    setAgent(core, threadId, b);
    expect((await say("two")).notices).toEqual(["session.handoff"]);
    await say("three");
    expect(getSyncedRunOrdinal(core.db, threadId, a)).toBe(1);
    expect(getSyncedRunOrdinal(core.db, threadId, b)).toBe(3);

    setAgent(core, threadId, a);
    const back = await say("four");
    // 接回了 a 原来的会话,只补发它没参与的第 2、3 轮
    expect(back.text).toMatch(/^echo\[resumed\]: Context handoff: since your last turn/);
    expect(back.text).toContain("User: two");
    expect(back.text).toContain("User: three");
    // 第一条就是第 2 轮(b 的回复里回显了它自己收到的整段交接,所以不能直接搜 "User: one")
    expect(back.text).toMatch(/Continue from it\.\n\nUser: two\n/);
    expect(back.text).toMatch(/User message:\nfour $/);
    expect(back.notices).toEqual(["session.handoff", "session.handoffDelta"]);
    expect(getSyncedRunOrdinal(core.db, threadId, a)).toBe(4);

    // 再来回一次:游标已经推进到第 4 轮,这次只补第 5 轮
    setAgent(core, threadId, b);
    await say("five");
    setAgent(core, threadId, a);
    expect((await say("six")).text).toMatch(/Continue from it\.\n\nUser: five\n/);
  }, 30_000);

  it("does not drop the session when only the model changes through setAgent", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const threadId = create(core, project.id, "demo");
    await send(core, threadId);
    setAgent(core, threadId, "demo", "fake-smart");
    expect(getProviderSession(core.db, threadId, "demo")).not.toBeNull();
    const next = await send(core, threadId);
    expect(next.text).toBe("echo[fake-smart]: hello ");
    expect(next.notices).toEqual([]);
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

  it("rejects an unknown agent", () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const threadId = create(core, project.id, "demo");
    expect(() => setAgent(core, threadId, "nope")).toThrow(/Unknown agent/);
  });

  it("takes a switch during a run, lets that run finish on the old agent, and runs the queued message on the new one", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const pi = core.agents.save({
      name: "fake pi",
      kind: "pi",
      command: `${process.execPath} ${FAKE_PI}`,
    });
    const threadId = create(core, project.id, "demo");
    await send(core, threadId);

    const slow = messageCommand(threadId, "think");
    core.sink.dispatch(slow);
    await waitForProjection(core, threadId, (p) => runStatus(p, slow.runId) === "running");
    setAgent(core, threadId, pi.id);
    const queued = messageCommand(threadId, "next");
    core.sink.dispatch(queued);

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, slow.runId) === "completed" && runStatus(p, queued.runId) === "completed",
    );
    expect(projection.thread.agentId).toBe(pi.id);
    // 在跑的那个回合是在旧会话里完成的;排队的消息在新 agent 的新会话里,并带着此前的对话
    expect(
      projection.turnItems.findLast((item) => item.type === "assistant_message")?.text,
    ).toMatch(/^echo: Context handoff[\s\S]*User message:\nnext $/);
    expect(core.sessions.count()).toBe(1);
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

describe("turning providers on and off", () => {
  it("leaves turned-off providers out of the default and refuses new threads and switches", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const info = core.agents.setEnabled("demo", false);
    expect(info.enabled).toBe(false);
    expect(core.agents.list().agents.find((agent) => agent.id === "demo")?.enabled).toBe(false);
    expect(() => create(core, project.id, "demo")).toThrow(/turned off/);
    // 只剩没装的内置 agent:默认退回第一个开着的
    expect(core.agents.defaultId()).not.toBe("demo");

    core.agents.setEnabled("demo", true);
    expect(core.agents.defaultId()).toBe("demo");
    const threadId = create(core, project.id, "demo");
    expect(() => core.agents.setEnabled("nope", false)).toThrow(/Unknown agent/);

    // 关掉之后,用它的对话发不出消息,换到别的 Provider 也会被拒绝
    core.agents.setEnabled("demo", false);
    const command = messageCommand(threadId, "hello");
    core.sink.dispatch(command);
    const projection = await waitForProjection(core, threadId, ended);
    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.turnItems.find((item) => item.type === "error")?.message?.key).toBe(
      "run.agentDisabled",
    );
    expect(() =>
      core.sink.dispatch({
        type: "thread.setAgent",
        commandId: id("cmd"),
        threadId,
        agentId: "demo",
      }),
    ).toThrow(/turned off/);

    // 打开后恢复
    core.agents.setEnabled("demo", true);
    const again = messageCommand(threadId, "hello");
    core.sink.dispatch(again);
    expect(runStatus(await waitForProjection(core, threadId, ended), again.runId)).toBe(
      "completed",
    );
  });

  it("forgets the switch of a removed agent", () => {
    const core = start();
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT}`);
    core.agents.setEnabled(agentId, false);
    core.agents.remove(agentId);
    const again = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT}`);
    expect(core.agents.list().agents.find((agent) => agent.id === again)?.enabled).toBe(true);
  });
});

describe("migrating the old model picks", () => {
  it("turns the picked list into hidden and custom models", () => {
    const path = join(tempDir(), "old.sqlite");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE agent_models (
      agent_id TEXT PRIMARY KEY, fetched_json TEXT, fetched_at TEXT,
      selected_json TEXT NOT NULL DEFAULT '[]')`);
    old.prepare("INSERT INTO agent_models VALUES (?, ?, ?, ?)").run(
      "a",
      JSON.stringify({
        models: [
          { id: "x", name: "X" },
          { id: "y", name: "Y" },
        ],
        currentId: null,
      }),
      "2026-01-01T00:00:00.000Z",
      JSON.stringify([
        { id: "y", name: "Y" },
        { id: "typed", name: "typed" },
      ]),
    );
    old
      .prepare("INSERT INTO agent_models VALUES (?, NULL, NULL, ?)")
      .run("b", JSON.stringify([{ id: "only", name: "only" }]));
    old.close();

    const db = openDatabase(path);
    expect(getAgentModelState(db, "a")).toMatchObject({
      hidden: ["x"],
      custom: [{ id: "typed", name: "typed" }],
      favorites: [],
    });
    expect(getAgentModelState(db, "b")).toMatchObject({ hidden: [], custom: [{ id: "only" }] });
    db.close();
    // 再打开不会重复迁移
    const again = openDatabase(path);
    expect(getAgentModelState(again, "a").hidden).toEqual(["x"]);
    again.close();
  });

  it("adds the order column to a database from before manual ordering", () => {
    const path = join(tempDir(), "mid.sqlite");
    const mid = new DatabaseSync(path);
    mid.exec(`CREATE TABLE agent_models (
      agent_id TEXT PRIMARY KEY, fetched_json TEXT, fetched_at TEXT,
      hidden_json TEXT NOT NULL DEFAULT '[]', custom_json TEXT NOT NULL DEFAULT '[]',
      favorites_json TEXT NOT NULL DEFAULT '[]')`);
    mid.prepare("INSERT INTO agent_models (agent_id, hidden_json) VALUES ('a', '[\"x\"]')").run();
    mid.close();
    const db = openDatabase(path);
    expect(getAgentModelState(db, "a")).toMatchObject({ hidden: ["x"], order: [] });
    db.close();
  });
});

describe("agent status", () => {
  const status = (core: Core, agentId: string) =>
    core.agents.list().agents.find((agent) => agent.id === agentId)!;
  const acp = (core: Core, flags = "") =>
    savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} ${flags}`.trim());

  it("checks an ACP agent: the handshake gives the version, a deep check confirms sign-in", async () => {
    const core = start();
    const agentId = acp(core);
    expect(status(core, agentId)).toMatchObject({ status: "ready", checkedAt: null });

    const shallow = (await core.agents.refresh(agentId)).info;
    expect(shallow).toMatchObject({ status: "ready", auth: "unknown", version: "9.9.9" });
    expect(shallow.checkedAt).not.toBeNull();

    const deep = (await core.agents.refresh(agentId, { deep: true })).info;
    expect(deep).toMatchObject({ status: "ready", auth: "authenticated", version: "9.9.9" });
  });

  it("reports an ACP agent that is not signed in as a warning, and stops defaulting to it", async () => {
    const core = start();
    const agentId = acp(core, "--auth-required");
    expect(core.agents.defaultId()).toBe(agentId);

    // without a session the handshake cannot tell
    expect((await core.agents.refresh(agentId)).info.auth).toBe("unknown");
    const { info } = await core.agents.refresh(agentId, { deep: true });
    expect(info).toMatchObject({ status: "warning", auth: "unauthenticated" });
    expect(info.message).toContain("Fake login");
    expect(core.agents.defaultId()).toBe("demo");
  });

  it("asks an agent that implements auth/status instead of guessing from a new session", async () => {
    const core = start();
    // 这个 agent 没登录也建得起会话:只看会话会误报"已登录"
    const out = acp(core, "--auth-status=unauthenticated");
    const { info } = await core.agents.refresh(out);
    expect(info).toMatchObject({ status: "warning", auth: "unauthenticated" });
    expect(core.agents.defaultId()).toBe("demo");

    const inn = acp(core, "--auth-status=authenticated");
    expect((await core.agents.refresh(inn)).info).toMatchObject({
      status: "ready",
      auth: "authenticated",
      account: { label: "Fake account", detail: "FAKE_ACCOUNT" },
    });

    // 问不出来(unknown)就退回:浅检查不知道,深检查靠建会话
    const unknown = acp(core, "--auth-status=unknown");
    expect((await core.agents.refresh(unknown)).info.auth).toBe("unknown");
    expect((await core.agents.refresh(unknown, { deep: true })).info.auth).toBe("authenticated");
  });

  it("asks the agent's own CLI when it cannot report sign-in itself (devin)", async () => {
    const bin = tempDir("zulv-devin-bin-");
    const script = (output: string) => {
      writeFileSync(
        join(bin, "devin"),
        `#!/bin/sh\nif [ "$1" = "auth" ]; then echo "${output}"; exit 0; fi\nexec ${process.execPath} ${FAKE_AGENT}\n`,
      );
      chmodSync(join(bin, "devin"), 0o755);
    };
    // 启动 agent 的子进程按进程自己的 PATH 找命令(注册表的 env 只用来查"装没装"):不改的话,
    // 装了真 devin 的机器上这条测试会跑到真的上去
    const savedPath = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
    onTestFinished(() => {
      process.env.PATH = savedPath;
    });
    const core = startCore({
      dbPath: ":memory:",
      agents: (db) =>
        createAgentRegistry({
          db,
          fakeAgentCommand: [process.execPath, FAKE_AGENT],
          env: { PATH: bin },
        }),
    });
    cores.push(core);
    core.agents.add({ source: "builtin", base: "devin" });

    script("Not logged in.");
    // 建会话成功,但 CLI 说没登录:以 CLI 为准,并提示登录命令
    const out = (await core.agents.refresh("devin", { deep: true })).info;
    expect(out).toMatchObject({ status: "warning", auth: "unauthenticated" });
    expect(out.message).toContain("devin auth login");

    script("Logged in (via Devin).");
    expect((await core.agents.refresh("devin")).info).toMatchObject({
      status: "ready",
      auth: "authenticated",
      account: { label: "Devin" },
    });

    // 认不出输出:保持握手得到的结论
    script("something unexpected");
    expect((await core.agents.refresh("devin")).info.auth).toBe("unknown");
  });

  it("reports an agent that cannot start as an error with a short reason", async () => {
    const core = start();
    const agentId = savedAgent(core, "acp", `${process.execPath} -e process.exit(1)`);
    const { info } = await core.agents.refresh(agentId);
    expect(info.status).toBe("error");
    expect(info.message).toBeTruthy();
    expect(info.message).not.toContain("\n");
    expect(core.agents.defaultId()).toBe("demo");
  });

  it("checks pi: the version comes from --version, no usable model means not signed in", async () => {
    const core = start();
    const ok = savedAgent(core, "pi", `${process.execPath} ${FAKE_PI}`);
    expect((await core.agents.refresh(ok)).info).toMatchObject({
      status: "ready",
      auth: "authenticated",
      version: "1.2.3",
    });

    const signedOut = savedAgent(core, "pi", `${process.execPath} ${FAKE_PI} --no-models`);
    const { info } = await core.agents.refresh(signedOut);
    expect(info).toMatchObject({ status: "warning", auth: "unauthenticated", version: "1.2.3" });
    expect(info.message).toContain("/login");
  });

  it("does not check agents that are off, missing, or the demo", async () => {
    const core = start();
    const agentId = acp(core);
    core.agents.setEnabled(agentId, false);
    expect((await core.agents.refresh(agentId)).info).toMatchObject({
      status: "disabled",
      checkedAt: null,
    });
    // pi is on by default but not installed (PATH is empty)
    expect((await core.agents.refresh("pi")).info).toMatchObject({
      installed: false,
      status: "error",
      checkedAt: null,
    });
    expect((await core.agents.refresh("demo")).info).toMatchObject({
      status: "ready",
      checkedAt: null,
    });
    await expect(core.agents.refresh("nope")).rejects.toThrow(/Unknown/);
  });

  it("drops the result when the command changes", async () => {
    const core = start();
    const agentId = acp(core);
    await core.agents.refresh(agentId);
    expect(status(core, agentId).checkedAt).not.toBeNull();
    core.agents.save({
      agentId,
      name: "renamed",
      kind: "acp",
      command: `${process.execPath} ${FAKE_AGENT} --mcp-http`,
    });
    expect(status(core, agentId)).toMatchObject({ checkedAt: null, version: null });
  });

  it("holds back one failed background check over a ready agent, but not a manual refresh", async () => {
    const core = start();
    const dir = tempDir("zulv-flaky-");
    const script = join(dir, "flaky.sh");
    writeFileSync(
      script,
      `#!/bin/sh\n[ -e "${script}.fail" ] && exit 1\nexec "${process.execPath}" "${FAKE_AGENT}" "$@"\n`,
    );
    chmodSync(script, 0o755);
    const agentId = savedAgent(core, "acp", script);
    expect((await core.agents.refresh(agentId)).info.status).toBe("ready");

    writeFileSync(`${script}.fail`, "");
    const held = await core.agents.refresh(agentId, { deferFailure: true });
    expect(held.deferred).toBe(true);
    expect(held.info.status).toBe("ready");

    const shown = await core.agents.refresh(agentId);
    expect(shown.deferred).toBe(false);
    expect(shown.info.status).toBe("error");
    // once it is already failing, a background check shows the failure straight away
    expect((await core.agents.refresh(agentId, { deferFailure: true })).deferred).toBe(false);
  });
});
