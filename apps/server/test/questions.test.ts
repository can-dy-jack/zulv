import type { RuntimeAnswer, ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import {
  FAKE_AGENT,
  createThread,
  fakeAgentAdapter,
  id,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(flags: string[] = ["--ask"]) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...flags])),
  });
  cores.push(core);
  return core;
}

const respond = (
  core: Core,
  projection: ThreadProjection,
  optionId: string,
  answers?: ReadonlyArray<RuntimeAnswer>,
) =>
  core.sink.dispatch({
    type: "runtime-request.respond",
    commandId: id("cmd"),
    threadId: projection.thread.id,
    requestId: projection.runtimeRequests.find((request) => request.status === "pending")!.id,
    optionId,
    ...(answers === undefined ? {} : { answers }),
  });

const waiting = (p: ThreadProjection) => p.runs.some((run) => run.status === "waiting");
const finished = (p: ThreadProjection) =>
  p.runs.length === 1 &&
  p.runs.every((run) => !["starting", "running", "waiting", "queued"].includes(run.status));
const lastReply = (p: ThreadProjection) =>
  p.turnItems.filter((item) => item.type === "assistant_message").at(-1)?.text ?? "";
const answerOf = (p: ThreadProjection) =>
  JSON.parse(lastReply(p).match(/ANSWER:(\{.*\})/)![1]!) as {
    action: string;
    content?: Record<string, unknown>;
  };

describe("question cards (fake ACP agent, elicitation/create form)", () => {
  it("turns the form into questions and sends the answers back", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "askme"));
    let projection = await waitForProjection(core, threadId, waiting);
    const request = projection.runtimeRequests[0]!;
    expect(request.title).toBe("Please answer the following questions.");
    expect(request.options.map((option) => option.optionId)).toEqual(["submit", "skip"]);
    expect(request.questions).toEqual([
      {
        key: "question_0",
        header: "Store",
        prompt: "Which store?",
        kind: "single",
        options: [
          { value: "Redis", label: "Redis", description: "In-memory cache" },
          { value: "SQLite", label: "SQLite" },
        ],
        allowOther: true,
      },
      {
        key: "question_1",
        header: "Features",
        prompt: "Which features?",
        kind: "multi",
        options: [
          { value: "auth", label: "Auth" },
          { value: "cache", label: "Cache" },
        ],
        allowOther: true,
      },
    ]);

    // 回答必须对得上问题
    expect(() =>
      respond(core, projection, "submit", [{ key: "question_0", values: ["Nope"] }]),
    ).toThrow("Unknown answer option.");
    expect(() =>
      respond(core, projection, "submit", [{ key: "question_0", values: ["Redis", "SQLite"] }]),
    ).toThrow("Too many answers.");

    respond(core, projection, "submit", [
      { key: "question_0", values: ["Redis"], other: "with TTL" },
      { key: "question_1", values: ["auth", "cache"], other: "logging" },
    ]);
    projection = await waitForProjection(core, threadId, finished);
    expect(projection.runtimeRequests[0]).toMatchObject({
      status: "resolved",
      selectedOptionId: "submit",
    });
    expect(answerOf(projection)).toEqual({
      action: "accept",
      content: {
        question_0: "Redis",
        question_0_custom: "with TTL",
        question_1: ["auth", "cache"],
        question_1_custom: "logging",
      },
    });
  });

  it("carries a single question's text in the title and takes a typed answer", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "askone"));
    let projection = await waitForProjection(core, threadId, waiting);
    expect(projection.runtimeRequests[0]!.title).toBe("Which store should we use?");
    expect(projection.runtimeRequests[0]!.questions).toHaveLength(1);
    respond(core, projection, "submit", [{ key: "question_0", values: [], other: "Postgres" }]);
    projection = await waitForProjection(core, threadId, finished);
    expect(answerOf(projection)).toEqual({
      action: "accept",
      content: { question_0_custom: "Postgres" },
    });
  });

  it("skipping tells the agent the user declined", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "askme"));
    let projection = await waitForProjection(core, threadId, waiting);
    respond(core, projection, "skip");
    projection = await waitForProjection(core, threadId, finished);
    expect(answerOf(projection)).toEqual({ action: "decline" });
  });

  it("keeps a background question (Codex's async questions) answerable after the run ends", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "askasync"));
    let projection = await waitForProjection(
      core,
      threadId,
      (p) => finished(p) && p.runtimeRequests.length === 1,
    );
    // 回合没进入等待,结束后问题还开着
    expect(projection.runs[0]!.status).toBe("completed");
    expect(projection.runtimeRequests[0]).toMatchObject({ status: "pending", background: true });
    respond(core, projection, "submit", [{ key: "question_0", values: [], other: "Postgres" }]);
    projection = await waitForProjection(
      core,
      threadId,
      (p) => p.runtimeRequests[0]!.status === "resolved",
    );
    expect(projection.runs[0]!.status).toBe("completed");
    core.sink.dispatch(messageCommand(threadId, "asyncanswer"));
    projection = await waitForProjection(
      core,
      threadId,
      (p) => p.runs.length === 2 && p.runs.every((run) => run.status === "completed"),
    );
    expect(lastReply(projection)).toContain(
      'ASYNC:{"action":"accept","content":{"question_0":"Postgres"}}',
    );
  });

  it("does not ask when the client did not declare form support", async () => {
    const core = start([]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "askme"));
    const projection = await waitForProjection(core, threadId, finished);
    expect(projection.runtimeRequests).toHaveLength(0);
  });
});
