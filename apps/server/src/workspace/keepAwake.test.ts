import type { RunStatus } from "@zulv/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createBus } from "../orchestration/bus.ts";
import type { StoredEvent } from "../orchestration/eventLog.ts";
import {
  KEEP_AWAKE_RELEASE_DELAY_MS as DELAY,
  KEEP_AWAKE_WAITING_LIMIT_MS as LIMIT,
  keepAwakeDecision,
  startKeepAwake,
  windowsKeepAwakeScript,
  type KeepAwakeHold,
} from "./keepAwake.ts";

describe("keepAwakeDecision", () => {
  const now = 1_000_000;

  it("stays awake while a run is starting or running", () => {
    expect(keepAwakeDecision([{ id: "a", status: "starting" }], new Map(), now)).toEqual({
      awake: true,
      recheckAt: null,
    });
    expect(
      keepAwakeDecision(
        [
          { id: "a", status: "waiting" },
          { id: "b", status: "running" },
        ],
        new Map([["a", now - LIMIT * 2]]),
        now,
      ),
    ).toEqual({ awake: true, recheckAt: null });
  });

  it("keeps a waiting run awake until the limit, then lets go", () => {
    const runs = [
      { id: "a", status: "waiting" as const },
      { id: "b", status: "waiting" as const },
    ];
    const since = new Map([
      ["a", now - 1000],
      ["b", now - LIMIT - 1],
    ]);
    expect(keepAwakeDecision(runs, since, now)).toEqual({
      awake: true,
      recheckAt: now - 1000 + LIMIT,
    });
    expect(keepAwakeDecision(runs, since, now + LIMIT)).toEqual({
      awake: false,
      recheckAt: null,
    });
    expect(keepAwakeDecision([], new Map(), now)).toEqual({ awake: false, recheckAt: null });
  });
});

describe("startKeepAwake", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(enabled = true) {
    const bus = createBus();
    const state = { enabled, runs: [] as { id: string; status: RunStatus }[] };
    const holds: { released: boolean; lose: () => void }[] = [];
    const hold: KeepAwakeHold = (onLost) => {
      const entry = { released: false, lose: onLost };
      holds.push(entry);
      return () => (entry.released = true);
    };
    const keepAwake = startKeepAwake({
      activeRuns: () => state.runs,
      bus,
      enabled: () => state.enabled,
      hold,
    });
    const emit = (type: string) =>
      bus.publish([
        { sequence: 0, event: { type, threadId: "t", occurredAt: "", payload: {} } },
      ] as unknown as StoredEvent[]);
    const set = (status: RunStatus | null, type = "run.updated") => {
      state.runs = status === null ? [] : [{ id: "r", status }];
      emit(type);
    };
    const held = () => holds.filter((entry) => !entry.released).length;
    return { state, holds, keepAwake, emit, set, held };
  }

  it("holds while a turn runs and lets go a while after the last one ends", () => {
    const { holds, set, held } = setup();
    expect(held()).toBe(0);
    set("starting", "run.created");
    set("running");
    expect(held()).toBe(1);
    set(null);
    vi.advanceTimersByTime(DELAY - 1);
    expect(held()).toBe(1);
    set("running");
    vi.advanceTimersByTime(DELAY);
    expect(held()).toBe(1);
    expect(holds).toHaveLength(1);
    set("completed");
    set(null);
    vi.advanceTimersByTime(DELAY);
    expect(held()).toBe(0);
  });

  it("only looks at run events and deleted threads", () => {
    const { state, emit, held } = setup();
    state.runs = [{ id: "r", status: "running" }];
    emit("turn-item.updated");
    expect(held()).toBe(0);
    emit("thread.deleted");
    expect(held()).toBe(1);
  });

  it("gives up on a turn that has waited for approval too long", () => {
    const { set, held } = setup();
    set("waiting");
    vi.advanceTimersByTime(LIMIT - 1);
    expect(held()).toBe(1);
    vi.advanceTimersByTime(1 + DELAY);
    expect(held()).toBe(0);
    set("running");
    set("waiting");
    vi.advanceTimersByTime(LIMIT - 1);
    expect(held()).toBe(1);
  });

  it("follows the setting, releasing at once when it is turned off", () => {
    const { state, keepAwake, set, held } = setup(false);
    set("running");
    expect(held()).toBe(0);
    state.enabled = true;
    keepAwake.refresh();
    expect(held()).toBe(1);
    state.enabled = false;
    keepAwake.refresh();
    expect(held()).toBe(0);
  });

  it("takes a new hold on the next run event when the old one is lost", () => {
    const { holds, set } = setup();
    set("running");
    set("running");
    expect(holds).toHaveLength(1);
    holds[0]!.lose();
    set("running");
    expect(holds).toHaveLength(2);
  });

  it("lets go and stops listening when stopped", () => {
    const { keepAwake, set, held } = setup();
    set("running");
    keepAwake.stop();
    expect(held()).toBe(0);
    set("running");
    expect(held()).toBe(0);
  });
});

describe("windowsKeepAwakeScript", () => {
  it("holds ES_CONTINUOUS | ES_SYSTEM_REQUIRED until the server exits", () => {
    const script = windowsKeepAwakeScript(4242);
    expect(script).toContain("SetThreadExecutionState([uint32]2147483649)");
    expect(2147483649).toBe(0x80000001);
    expect(script).toContain("Wait-Process -Id 4242");
  });
});
