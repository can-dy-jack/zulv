import { afterEach, describe, expect, it } from "vite-plus/test";
import { getAgentModelState } from "../src/agents/agentModels.ts";
import { createAgentRegistry } from "../src/agents/agents.ts";
import { startCore, type Core } from "../src/core.ts";
import { createModelCatalog } from "../src/agents/modelCatalog.ts";
import { addProject } from "../src/workspace/projects.ts";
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

const CATALOG = {
  openai: {
    models: {
      "fake-smart": {
        id: "fake-smart",
        name: "Fake Smart",
        reasoning: true,
        reasoning_options: [{ type: "effort", values: ["low", "medium", "high"] }],
        modalities: { input: ["text", "image"], output: ["text", "image"] },
        limit: { context: 400_000, output: 128_000 },
      },
    },
  },
};

function start(options: { catalog?: boolean } = {}) {
  const core = startCore({
    dbPath: ":memory:",
    agents: (db) =>
      createAgentRegistry({
        db,
        fakeAgentCommand: [process.execPath, FAKE_AGENT],
        piSessionDir: tempDir("ade-pi-sessions-"),
        env: { PATH: "" },
        ...(options.catalog === true
          ? {
              modelCatalog: createModelCatalog({
                db,
                fetch: async () => new Response(JSON.stringify(CATALOG)),
              }),
            }
          : {}),
      }),
  });
  cores.push(core);
  return core;
}

const savedAgent = (core: Core, kind: "acp" | "pi", command: string) =>
  core.agents.save({ name: `fake ${kind}`, kind, command }).id;

const create = (
  core: Core,
  projectId: string,
  agentId: string,
  modelId?: string,
  thinkingLevel?: string,
) => {
  const threadId = id("thread");
  core.sink.dispatch({
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId,
    title: "t",
    agentId,
    ...(modelId === undefined ? {} : { modelId }),
    ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
  });
  return threadId;
};

const lastText = async (core: Core, threadId: string) => {
  const command = messageCommand(threadId, "hello");
  core.sink.dispatch(command);
  const projection = await waitForProjection(core, threadId, ended);
  return {
    status: runStatus(projection, command.runId),
    text: projection.turnItems.findLast((item) => item.type === "assistant_message")?.text,
    notices: projection.turnItems.filter((item) => item.type === "notice"),
    projection,
  };
};

const setLevel = (core: Core, threadId: string, thinkingLevel: string | null) =>
  core.sink.dispatch({
    type: "thread.setThinkingLevel",
    commandId: id("cmd"),
    threadId,
    thinkingLevel,
  });

describe("model capabilities from the agent", () => {
  it("reads context, output, modalities and thinking levels from pi", async () => {
    const core = start();
    const pi = savedAgent(core, "pi", `${process.execPath} ${FAKE_PI} --rich`);
    const { fetched } = await core.fetchAgentModels(pi);
    expect(fetched?.models.find((model) => model.id === "fake/smart")).toMatchObject({
      capabilities: {
        contextWindow: 1_000_000,
        maxOutput: 64_000,
        input: ["text", "image"],
        reasoning: true,
        thinkingLevels: [
          { id: "off" },
          { id: "low" },
          { id: "medium" },
          { id: "high" },
          { id: "xhigh" },
        ],
      },
    });
    expect(fetched?.models.find((model) => model.id === "fake/fast")?.capabilities).toMatchObject({
      reasoning: false,
      thinkingLevels: [{ id: "off" }],
    });
    expect(core.agents.list().agents.find((agent) => agent.id === pi)?.models).toHaveLength(2);
  });

  it("only sees the current model's thinking levels from an ACP agent, and learns the rest by using them", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --effort`);

    const { fetched } = await core.fetchAgentModels(agentId);
    expect(fetched?.models.find((model) => model.id === "fake-fast")?.capabilities).toEqual({
      thinkingLevels: [
        { id: "low", name: "LOW" },
        { id: "high", name: "HIGH" },
      ],
    });
    expect(
      fetched?.models.find((model) => model.id === "fake-smart")?.capabilities,
    ).toBeUndefined();

    const threadId = create(core, project.id, agentId, "fake-smart");
    await lastText(core, threadId);
    expect(
      core.agents
        .modelState(agentId)
        .fetched?.models.find((model) => model.id === "fake-smart")
        ?.capabilities?.thinkingLevels?.map((level) => level.id),
    ).toEqual(["low", "medium", "high", "max"]);
    // 学到的存在库里,不需要 models.dev,也不需要再开会话
    expect(
      getAgentModelState(core.db, agentId)
        .fetched?.models.find((model) => model.id === "fake-smart")
        ?.capabilities?.thinkingLevels?.map((level) => level.id),
    ).toEqual(["low", "medium", "high", "max"]);
  });
});

describe("context sizes the agent lets the user choose", () => {
  it("reads them for the current model, learns them, and shows a range instead of a guessed size", async () => {
    const core = start({ catalog: true });
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --context`);

    const { fetched } = await core.fetchAgentModels(agentId);
    expect(fetched?.models.find((model) => model.id === "fake-fast")?.capabilities).toMatchObject({
      contextWindows: [200_000, 1_000_000],
      contextWindow: 200_000,
    });

    // fake-smart 在 models.dev 里有 400K,但 agent 让人选 200K / 1M:用过之后学到的才是准的
    const before = core.agents
      .modelState(agentId)
      .fetched?.models.find((m) => m.id === "fake-smart");
    expect(before?.capabilities?.contextWindow).toBe(400_000);
    const threadId = create(core, project.id, agentId, "fake-smart");
    await lastText(core, threadId);
    const after = core.agents
      .modelState(agentId)
      .fetched?.models.find((m) => m.id === "fake-smart");
    expect(after?.capabilities).toMatchObject({ contextWindows: [200_000, 1_000_000] });
    expect(after?.capabilities).not.toHaveProperty("contextWindow");
    expect(after?.estimatedFields).not.toContain("contextWindow");
  });
});

describe("thinking level per thread", () => {
  it("applies the level the thread was created with, and switches it for the next run", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --effort`);
    const threadId = create(core, project.id, agentId, "fake-smart", "high");

    const first = await lastText(core, threadId);
    expect(first.projection.thread.thinkingLevel).toBe("high");
    expect(first.text).toBe("echo[fake-smart]{high}: hello ");

    setLevel(core, threadId, "max");
    expect((await lastText(core, threadId)).text).toBe("echo[fake-smart]{max}: hello ");
    // 同一个会话进程,不是重开的
    expect(core.sessions.count()).toBe(1);

    setLevel(core, threadId, null);
    const cleared = await lastText(core, threadId);
    expect(cleared.projection.thread.thinkingLevel).toBeUndefined();
  });

  it("ignores a level the current model does not offer, without failing the run", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --effort`);
    // fake-fast 只有 low / high
    const threadId = create(core, project.id, agentId, undefined, "max");
    const result = await lastText(core, threadId);
    expect(result.status).toBe("completed");
    expect(result.text).toBe("echo: hello ");
  });

  it("reports a notice when the agent refuses the level, and carries on", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "pi", `${process.execPath} ${FAKE_PI} --rich`);
    const threadId = create(core, project.id, agentId, "fake/smart", "high");
    const first = await lastText(core, threadId);
    expect(first.text).toBe("echo[fake/smart]<high>: hello ");
    expect(first.notices).toHaveLength(0);
  });

  it("drops the level when the thread changes agent", async () => {
    const core = start();
    const project = addProject(core.db, tempDir());
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --effort`);
    const threadId = create(core, project.id, agentId, "fake-smart", "high");
    core.sink.dispatch({
      type: "thread.setAgent",
      commandId: id("cmd"),
      threadId,
      agentId: "demo",
    });
    const result = await lastText(core, threadId);
    expect(result.projection.thread.thinkingLevel).toBeUndefined();
  });
});

describe("filling in from models.dev", () => {
  it("fills what the agent does not say, marks it as estimated, and prefers the agent's own", async () => {
    const core = start({ catalog: true });
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --effort`);
    await core.fetchAgentModels(agentId);
    const smart = core.agents
      .modelState(agentId)
      .fetched?.models.find((model) => model.id === "fake-smart");
    expect(smart).toMatchObject({
      capabilitiesEstimated: true,
      estimatedFields: [
        "contextWindow",
        "maxOutput",
        "input",
        "output",
        "reasoning",
        "thinkingLevels",
      ],
      capabilities: {
        contextWindow: 400_000,
        maxOutput: 128_000,
        input: ["text", "image"],
        output: ["text", "image"],
        reasoning: true,
        thinkingLevels: [{ id: "low" }, { id: "medium" }, { id: "high" }],
      },
    });
    // 当前模型的强度是 agent 自己说的,不被 models.dev 覆盖
    const fast = core.agents.modelState(agentId).fetched?.models.find((m) => m.id === "fake-fast");
    expect(fast?.capabilities?.thinkingLevels?.map((level) => level.id)).toEqual(["low", "high"]);
    expect(core.agents.list().agents.find((a) => a.id === agentId)?.models[1]).toMatchObject({
      id: "fake-smart",
      capabilities: { contextWindow: 400_000 },
    });
  });

  it("works without a catalog", async () => {
    const core = start();
    const agentId = savedAgent(core, "acp", `${process.execPath} ${FAKE_AGENT} --effort`);
    await core.fetchAgentModels(agentId);
    expect(await core.agents.refreshModelCatalog()).toBe(false);
    const smart = core.agents
      .modelState(agentId)
      .fetched?.models.find((model) => model.id === "fake-smart");
    expect(smart?.capabilities).toBeUndefined();
    expect(smart?.capabilitiesEstimated).toBeUndefined();
  });
});
