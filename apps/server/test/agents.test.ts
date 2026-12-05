import { afterEach, describe, expect, it } from "vite-plus/test";
import { createAgentRegistry } from "../src/agents.ts";
import { startCore, type Core } from "../src/core.ts";
import { addProject } from "../src/projects.ts";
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

const create = (core: Core, projectId: string, agentId?: string) => {
  const threadId = id("thread");
  core.sink.dispatch({
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId,
    title: "t",
    ...(agentId === undefined ? {} : { agentId }),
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
