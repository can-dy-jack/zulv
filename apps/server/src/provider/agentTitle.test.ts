import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../core.ts";
import {
  createThread,
  fakeAgentAdapter,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "../../test/helpers.ts";
import { createIngestor } from "./ingestor.ts";

const cores: Core[] = [];
const releases: Array<() => void> = [];
afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function setup() {
  // 生成器永远不回:标题只能由 agent 推来的顶替
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter()),
    titleGenerator: () => ({
      generate: () => new Promise((resolve) => releases.push(() => resolve(null))),
    }),
    titleAgentGraceMs: 0,
  });
  cores.push(core);
  const ingestor = createIngestor({ db: core.db, sink: core.sink });
  const { threadId } = createThread(core);
  return { core, ingestor, threadId };
}

describe("agent-provided titles", () => {
  it("ignores placeholders, then replaces the pending first-message title with the real one", async () => {
    const { core, ingestor, threadId } = setup();
    core.sink.dispatch(messageCommand(threadId, "Please design a retry policy for flaky calls"));
    const pending = await waitForProjection(
      core,
      threadId,
      (p) => p.thread.titleRegeneration?.mode === "initial",
    );
    const agentId = pending.thread.agentId ?? "";

    ingestor.agentTitle(threadId, agentId, "Please design a retry policy for…");
    ingestor.agentTitle(threadId, agentId, "Please design a retry policy for flaky calls");
    expect(
      (await waitForProjection(core, threadId, () => true)).thread.titleRegeneration,
    ).toBeDefined();

    ingestor.agentTitle(threadId, agentId, "Retry policy for flaky calls");
    const done = await waitForProjection(core, threadId, (p) => !p.thread.titleRegeneration);
    expect(done.thread.title).toBe("Retry policy for flaky calls");

    // once settled, a later push does not churn the title
    ingestor.agentTitle(threadId, agentId, "Something else entirely");
    expect((await waitForProjection(core, threadId, () => true)).thread.title).toBe(
      "Retry policy for flaky calls",
    );
  });

  it("leaves a title the user chose alone", async () => {
    const { core, ingestor, threadId } = setup();
    core.sink.dispatch(messageCommand(threadId, "Please design a retry policy for flaky calls"));
    const pending = await waitForProjection(
      core,
      threadId,
      (p) => p.thread.titleRegeneration?.mode === "initial",
    );
    core.sink.dispatch({ type: "thread.rename", commandId: "r1", threadId, title: "Mine" });
    ingestor.agentTitle(threadId, pending.thread.agentId ?? "", "Retry policy for flaky calls");
    const projection = await waitForProjection(core, threadId, () => true);
    expect(projection.thread).toMatchObject({ title: "Mine", titleRenamed: true });
  });
});
