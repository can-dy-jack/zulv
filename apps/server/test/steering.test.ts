import type { ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import {
  createThread,
  ended,
  FAKE_AGENT,
  fakeAgentAdapter,
  fakePiAdapter,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(adapter: Parameters<typeof singleAgent>[0]) {
  const core = startCore({ dbPath: ":memory:", agents: singleAgent(adapter) });
  updateServerSettings(core.db, { responseStreaming: "realtime" });
  cores.push(core);
  return core;
}

const running = (runId: string) => (p: ThreadProjection) =>
  p.runs.some((run) => run.id === runId && run.status === "running" && run.steerable === true);

const shape = (p: ThreadProjection) =>
  p.turnItems
    .filter((item) => item.type === "user_message" || item.type === "assistant_message")
    .map((item): [string, string, string] => [item.runId, item.type, item.text.trim()]);

describe.each([
  ["ACP (_session/steering)", () => fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--steering"])],
  ["pi (steer)", () => fakePiAdapter()],
])("steering a running turn: %s", (_name, adapter) => {
  it("folds the message into the running turn", async () => {
    const core = start(adapter());
    const { threadId } = createThread(core);
    const first = messageCommand(threadId, "wait for it");
    core.sink.dispatch(first);
    await waitForProjection(core, threadId, running(first.runId));

    const steer = messageCommand(threadId, "also this", { steer: true });
    core.sink.dispatch(steer);

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => ended(p) && p.runs.every((run) => run.status !== "queued"),
    );
    const folded = projection.runs.find((run) => run.id === steer.runId)!;
    expect(folded.status).toBe("cancelled");
    expect(folded.steeredInto).toBe(first.runId);
    expect(projection.runs.find((run) => run.id === first.runId)?.status).toBe("completed");
    const items = shape(projection);
    expect(items[0]).toEqual([first.runId, "user_message", "wait for it"]);
    expect(items).toContainEqual([first.runId, "user_message", "also this"]);
    const steeredAt = items.findIndex((item) => item[2] === "also this");
    // 插话之后的回复另起一段(插话前没写完的那点文字也会落在后面)
    expect(
      items
        .slice(steeredAt + 1)
        .some((item) => item[1] === "assistant_message" && item[2].endsWith("steered: also this")),
    ).toBe(true);
    expect(items.every((item) => item[0] === first.runId)).toBe(true);
  });
});

describe("steering falls back to the queue", () => {
  it("queues normally when the agent did not declare steering", async () => {
    const core = start(fakeAgentAdapter(process.execPath, [FAKE_AGENT]));
    const { threadId } = createThread(core);
    const first = messageCommand(threadId, "wait for it");
    core.sink.dispatch(first);
    await waitForProjection(core, threadId, (p) =>
      p.runs.some((run) => run.id === first.runId && run.status === "running"),
    );
    const steer = messageCommand(threadId, "next", { steer: true });
    core.sink.dispatch(steer);
    const queued = (await waitForProjection(core, threadId, () => true)).runs.find(
      (run) => run.id === steer.runId,
    );
    expect(queued?.status).toBe("queued");
    expect(queued?.steering).toBeUndefined();

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => ended(p) && p.runs.every((run) => run.status === "completed"),
    );
    expect(shape(projection).map((item) => item[0])).toEqual([
      first.runId,
      first.runId,
      steer.runId,
      steer.runId,
    ]);
  });

  it("pi: a steer that never reached the turn is dropped from pi and runs as the next turn", async () => {
    const core = start(fakePiAdapter());
    const { threadId } = createThread(core);
    const first = messageCommand(threadId, "deaf");
    core.sink.dispatch(first);
    await waitForProjection(core, threadId, running(first.runId));
    const steer = messageCommand(threadId, "also this", { steer: true });
    core.sink.dispatch(steer);

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => ended(p) && p.runs.every((run) => run.status === "completed"),
    );
    expect(projection.runs.find((run) => run.id === steer.runId)?.steering).toBeUndefined();
    const items = shape(projection);
    expect(items.filter((item) => item[2] === "also this")).toEqual([
      [steer.runId, "user_message", "also this"],
    ]);
    expect(items.some((item) => item[2].includes("steered:"))).toBe(false);
    expect(items.at(-1)).toEqual([steer.runId, "assistant_message", "echo: also this"]);
  });
});
