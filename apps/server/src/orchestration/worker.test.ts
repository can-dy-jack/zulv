import type { EffectType } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { createCore, createThread, messageCommand } from "../../test/helpers.ts";
import type { OutboxRow } from "./outbox.ts";
import { startWorker, type Executor, type Executors } from "./worker.ts";

const deferred = <T = void>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const noop: Executor = async () => {};
const executors = (overrides: Partial<Executors> = {}): Executors => ({
  "provider-turn.start": noop,
  "provider-turn.interrupt": noop,
  "provider-turn.steer": noop,
  "runtime-request.respond": noop,
  "checkpoint.capture": noop,
  "thread.cleanup": noop,
  "thread.title.generate": noop,
  "provider-session.reset": noop,
  "provider-session.runtime-mode": noop,
  "provider-session.title": noop,
  "provider-session.plan-mode": noop,
  "thread.rewind": noop,
  "thread.fork.prepare": noop,
  ...overrides,
});
const rows = (core: ReturnType<typeof createCore>) =>
  core.db
    .prepare(
      "SELECT effect_type, status, attempt_count, thread_id FROM effect_outbox ORDER BY created_at, rowid",
    )
    .all() as {
    effect_type: EffectType;
    status: string;
    attempt_count: number;
    thread_id: string;
  }[];

describe("worker", () => {
  it("runs a provider-turn.start effect after a message is dispatched", async () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const command = messageCommand(threadId);
    const called = deferred<unknown>();
    const worker = startWorker(
      core.db,
      core.bus,
      executors({ "provider-turn.start": async (payload) => called.resolve(payload) }),
    );

    core.sink.dispatch(command);

    expect(await called.promise).toEqual({ runId: command.runId });
    await worker.stop();
    expect(rows(core).map((r) => r.status)).toEqual(["succeeded"]);
  });

  it("serializes effects within a thread but runs different threads in parallel", async () => {
    const core = createCore();
    const a = createThread(core);
    const b = createThread(core);
    const log: string[] = [];
    const releaseA = deferred();
    const startedA = deferred();
    const startedB = deferred();
    const capturedA = deferred();
    const worker = startWorker(
      core.db,
      core.bus,
      executors({
        "provider-turn.start": async (payload: { runId: string }, row: OutboxRow) => {
          log.push(`start:${row.thread_id === a.threadId ? "a" : "b"}`);
          if (row.thread_id === a.threadId) {
            startedA.resolve();
            await releaseA.promise;
            log.push("start:a:end");
          } else startedB.resolve();
          void payload;
        },
        "checkpoint.capture": async () => {
          log.push("capture:a");
          capturedA.resolve();
        },
      }),
    );

    const first = messageCommand(a.threadId);
    core.sink.dispatch(first);
    core.sink.write(a.threadId, [], [{ type: "checkpoint.capture", runId: first.runId }]);
    await startedA.promise;
    core.sink.dispatch(messageCommand(b.threadId));
    await startedB.promise;
    expect(log).toEqual(["start:a", "start:b"]);

    releaseA.resolve();
    await capturedA.promise;
    expect(log).toEqual(["start:a", "start:b", "start:a:end", "capture:a"]);
    await worker.stop();
  });

  it("retries checkpoint.capture, then succeeds", async () => {
    const core = createCore();
    const { threadId } = createThread(core);
    let attempts = 0;
    const done = deferred();
    const worker = startWorker(
      core.db,
      core.bus,
      executors({
        "checkpoint.capture": async () => {
          attempts += 1;
          if (attempts < 3) throw new Error("boom");
          done.resolve();
        },
      }),
      { retryBaseMs: 0 },
    );

    core.sink.write(threadId, [], [{ type: "checkpoint.capture", runId: "r" }]);
    await done.promise;
    await worker.stop();

    expect(attempts).toBe(3);
    expect(rows(core)[0]).toMatchObject({ status: "succeeded", attempt_count: 3 });
  });

  it("fails other effects immediately and reports the permanent failure", async () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const failure = deferred<{ type: EffectType; error: unknown }>();
    const worker = startWorker(
      core.db,
      core.bus,
      executors({
        "provider-turn.start": async () => {
          throw new Error("no agent");
        },
      }),
      { onPermanentFailure: (row, error) => failure.resolve({ type: row.effect_type, error }) },
    );

    core.sink.dispatch(messageCommand(threadId));
    const result = await failure.promise;
    await worker.stop();

    expect(result.type).toBe("provider-turn.start");
    expect(String(result.error)).toContain("no agent");
    expect(rows(core)[0]).toMatchObject({ status: "failed", attempt_count: 1 });
  });

  it("gives up on checkpoint.capture after the attempt limit", async () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const failure = deferred();
    const worker = startWorker(
      core.db,
      core.bus,
      executors({
        "checkpoint.capture": async () => {
          throw new Error("always");
        },
      }),
      { retryBaseMs: 0, maxAttempts: 2, onPermanentFailure: () => failure.resolve() },
    );
    core.sink.write(threadId, [], [{ type: "checkpoint.capture", runId: "r" }]);
    await failure.promise;
    await worker.stop();
    expect(rows(core)[0]).toMatchObject({ status: "failed", attempt_count: 2 });
  });
});
