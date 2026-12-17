import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import type { AgentResolver } from "../src/agents/agents.ts";
import { claimNext, enqueue } from "../src/orchestration/outbox.ts";
import {
  createTitleGenerator,
  type TitleGenerator,
  type TitleRequest,
} from "../src/threads/threadTitle.ts";
import {
  createCore,
  createThread,
  ended,
  fakeAgentAdapter,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

function start(generate: (request: TitleRequest) => Promise<string | null>) {
  const requests: TitleRequest[] = [];
  const titles: TitleGenerator = {
    generate: (request) => {
      requests.push(request);
      return generate(request);
    },
  };
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter()),
    titleGenerator: () => titles,
    titleAgentGraceMs: 0,
    retryBaseMs: 5,
  });
  cores.push(core);
  return { core, requests };
}

const titleOf = (core: Core, threadId: string, done: (title: string) => boolean) =>
  waitForProjection(core, threadId, (p) => done(p.thread.title) && !p.thread.titleRegeneration);

describe("thread titles", () => {
  it("shows the start of the first message at once, then swaps in the generated title", async () => {
    const generated = deferred<string | null>();
    const { core, requests } = start(() => generated.promise);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "fix the login redirect loop\nplease"));

    const pending = await waitForProjection(
      core,
      threadId,
      (p) => p.thread.titleRegeneration !== undefined,
    );
    expect(pending.thread.title).toBe("fix the login redirect loop");
    // the turn does not wait for the title
    await waitForProjection(core, threadId, ended);

    generated.resolve("Login Redirect Loop");
    const done = await titleOf(core, threadId, (title) => title === "Login Redirect Loop");
    expect(done.thread).not.toHaveProperty("titleRegeneration");
    expect(done.thread).not.toHaveProperty("titleError");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      mode: "initial",
      text: "fix the login redirect loop\nplease",
    });
  });

  it("does not title again after the first message, and not at all when the user chose a title", async () => {
    const { core, requests } = start(async () => "Generated");
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "first message, long enough to be a real subject"));
    await titleOf(core, threadId, (title) => title === "Generated");
    await waitForProjection(core, threadId, ended);
    core.sink.dispatch(messageCommand(threadId, "second"));
    await waitForProjection(core, threadId, (p) => p.runs.length === 2 && ended(p));
    expect(requests).toHaveLength(1);

    const chosen = createThread(core);
    core.sink.dispatch({
      type: "thread.rename",
      commandId: "rename-1",
      threadId: chosen.threadId,
      title: "Mine",
    });
    core.sink.dispatch(messageCommand(chosen.threadId, "hello"));
    const projection = await waitForProjection(core, chosen.threadId, ended);
    expect(projection.thread).toMatchObject({ title: "Mine", titleRenamed: true });
    expect(requests).toHaveLength(1);
  });

  it("drops a generated title that arrives after the user renamed the thread", async () => {
    const generated = deferred<string | null>();
    const { core } = start(() => generated.promise);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "something"));
    await waitForProjection(core, threadId, (p) => p.thread.titleRegeneration !== undefined);

    core.sink.dispatch({ type: "thread.rename", commandId: "r1", threadId, title: "My own" });
    generated.resolve("Late AI title");
    await waitForProjection(core, threadId, ended);
    // the late result is a no-op: give the worker a turn to run it
    await new Promise((resolve) => setTimeout(resolve, 50));
    const projection = await waitForProjection(core, threadId, () => true);
    expect(projection.thread).toMatchObject({ title: "My own", titleRenamed: true });
    expect(projection.thread).not.toHaveProperty("titleRegeneration");
  });

  it("keeps the first-message title and records why when generation keeps failing", async () => {
    let calls = 0;
    const { core } = start(async () => {
      calls += 1;
      throw new Error("not logged in");
    });
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "do the thing"));

    const projection = await waitForProjection(
      core,
      threadId,
      (p) => p.thread.titleError !== undefined,
    );
    expect(projection.thread).toMatchObject({
      title: "do the thing",
      titleError: { key: "title.generationFailed", params: { detail: "not logged in" } },
    });
    expect(projection.thread).not.toHaveProperty("titleRegeneration");
    expect(calls).toBe(3);

    // retry by hand: the error goes away while it runs
    core.sink.dispatch({ type: "thread.regenerateTitle", commandId: "again", threadId });
    const retrying = await waitForProjection(
      core,
      threadId,
      (p) => p.thread.titleRegeneration !== undefined,
    );
    expect(retrying.thread).not.toHaveProperty("titleError");
  });

  it("regenerates from the whole conversation and takes the title back from the user", async () => {
    const { core, requests } = start(async (request) =>
      request.mode === "initial" ? "First title" : "Better title",
    );
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "what is the plan for the big refactor"));
    await waitForProjection(core, threadId, ended);
    await titleOf(core, threadId, (title) => title === "First title");
    core.sink.dispatch({ type: "thread.rename", commandId: "r1", threadId, title: "Typo" });

    core.sink.dispatch({ type: "thread.regenerateTitle", commandId: "regen", threadId });
    const projection = await titleOf(core, threadId, (title) => title === "Better title");
    expect(projection.thread).not.toHaveProperty("titleRenamed");
    const request = requests.at(-1)!;
    expect(request).toMatchObject({ mode: "regenerate", previousTitle: "Typo" });
    expect(request.text).toContain("User: what is the plan for the big refactor");
    expect(request.text).toContain("Assistant: echo: what is the plan for the big refactor");
  });

  it("refines the title after the first turn when the first message says too little", async () => {
    const { core, requests } = start(async (request) =>
      request.mode === "initial" ? "Hmm" : "Refined from reply",
    );
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "look at this"));
    await titleOf(core, threadId, (title) => title === "Refined from reply");
    expect(requests.map((r) => r.mode)).toEqual(["initial", "regenerate"]);
    expect(requests[1]!.text).toContain("Assistant: echo: look at this");
  });

  it("keeps the title when the generator has nothing to say, and refuses an empty thread", async () => {
    const { core } = start(async () => null);
    const { threadId } = createThread(core);
    expect(() =>
      core.sink.dispatch({ type: "thread.regenerateTitle", commandId: "early", threadId }),
    ).toThrow("Send a message first.");
    core.sink.dispatch(messageCommand(threadId, "hello there"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => ended(p) && p.thread.titleRegeneration === undefined,
    );
    expect(projection.thread.title).toBe("hello there");
  });
});

describe("title generator over a real ACP agent", () => {
  it("opens a throwaway session on the preferred model and returns the reply as the title", async () => {
    const adapter = fakeAgentAdapter();
    const agent = {
      id: "fake",
      name: "fake",
      kind: "acp" as const,
      command: [],
      builtin: false,
      source: "command" as const,
      env: {},
      enabledByDefault: true,
      titleModels: [/^nope$/, /smart/],
    };
    const agents: AgentResolver = {
      get: () => ({ agent, adapter }),
      isEnabled: () => true,
      defaultId: () => "fake",
    };
    const title = await createTitleGenerator({ agents }).generate({
      agentId: "fake",
      mode: "initial",
      text: "fix the login bug",
      previousTitle: "t",
    });
    // the fake agent echoes the prompt and names the model it ran on, so this shows which one was used
    expect(title).toMatch(/^echo\[fake-smart\]: Write a short title/);
  });
});

describe("outbox lanes", () => {
  it("lets a title run beside the thread's other effects and never claims two for one thread", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const title = (requestId: string) =>
      enqueue(core.db, null, threadId, {
        type: "thread.title.generate",
        requestId,
        mode: "initial",
      });
    title("a");
    expect(claimNext(core.db)?.effect_type).toBe("thread.title.generate");
    // a title is running: another title for the same thread waits, an interrupt does not
    title("b");
    enqueue(core.db, null, threadId, { type: "provider-turn.interrupt", runId: "r" });
    expect(claimNext(core.db)?.effect_type).toBe("provider-turn.interrupt");
    expect(claimNext(core.db)).toBeUndefined();
  });

  it("does not make a title wait for the thread's running effect, and caps titles overall", () => {
    const core = createCore();
    const first = createThread(core);
    enqueue(core.db, null, first.threadId, { type: "provider-turn.start", runId: "r" });
    expect(claimNext(core.db)?.effect_type).toBe("provider-turn.start");
    const title = (threadId: string) =>
      enqueue(core.db, null, threadId, {
        type: "thread.title.generate",
        requestId: threadId,
        mode: "initial",
      });
    title(first.threadId);
    expect(claimNext(core.db)?.effect_type).toBe("thread.title.generate");
    const others = [createThread(core), createThread(core)];
    for (const other of others) title(other.threadId);
    expect(claimNext(core.db)?.effect_type).toBe("thread.title.generate");
    // two are running now: the cap holds the third back
    expect(claimNext(core.db)).toBeUndefined();
  });
});
