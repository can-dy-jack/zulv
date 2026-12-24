import { describe, expect, it } from "vite-plus/test";
import { CHIMES, createChimePlayer, type AudioContextLike } from "./sound.ts";

function fakeContext(state: "running" | "suspended" = "running") {
  const started: Array<{ frequency: number; at: number }> = [];
  const calls = { resume: 0, suspend: 0 };
  let frequency = 0;
  const ctx = {
    currentTime: 10,
    state: state as string,
    destination: {},
    resume: () => {
      calls.resume += 1;
      ctx.state = "running";
      return Promise.resolve();
    },
    suspend: () => {
      calls.suspend += 1;
      ctx.state = "suspended";
      return Promise.resolve();
    },
    createOscillator: () => ({
      type: "",
      frequency: { setValueAtTime: (value: number) => void (frequency = value) },
      connect: () => undefined,
      start: (at: number) => void started.push({ frequency, at }),
      stop: () => {},
    }),
    createGain: () => ({
      gain: {
        setValueAtTime: () => undefined,
        linearRampToValueAtTime: () => undefined,
        exponentialRampToValueAtTime: () => undefined,
      },
      connect: () => undefined,
    }),
  };
  return { ctx: ctx as AudioContextLike, started, calls };
}

const manualTimers = () => {
  const queue: Array<() => void> = [];
  return {
    queue,
    timers: { setTimeout: (run: () => void) => queue.push(run), clearTimeout: () => {} },
  };
};

describe("createChimePlayer", () => {
  it("plays each kind's notes in order, then suspends the context", () => {
    const { ctx, started, calls } = fakeContext();
    const { queue, timers } = manualTimers();
    const play = createChimePlayer(() => ctx, timers);
    play("completed");
    expect(started.map((note) => note.frequency)).toEqual(
      CHIMES.completed.map((note) => note.frequency),
    );
    expect(started[1]!.at).toBeGreaterThan(started[0]!.at);
    queue.shift()!();
    expect(calls.suspend).toBe(1);
  });

  it("resumes a suspended context before playing, and reuses it", async () => {
    const { ctx, started, calls } = fakeContext("suspended");
    let created = 0;
    const play = createChimePlayer(() => {
      created += 1;
      return ctx;
    }, manualTimers().timers);
    play("approval");
    await Promise.resolve();
    play("failed");
    expect(calls.resume).toBe(1);
    expect(created).toBe(1);
    expect(started).toHaveLength(CHIMES.approval.length + CHIMES.failed.length);
  });

  it("stays quiet without throwing when there is no audio", () => {
    expect(() => createChimePlayer(() => null)("completed")).not.toThrow();
    expect(() =>
      createChimePlayer(() => {
        throw new Error("no audio device");
      })("completed"),
    ).not.toThrow();
  });
});
