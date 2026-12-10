import { describe, expect, it } from "vite-plus/test";
import { count, createCore, createThread, id, messageCommand } from "../../test/helpers.ts";
import type { StoredEvent } from "./eventLog.ts";
import { CommandRejected } from "./sink.ts";

describe("sink.dispatch", () => {
  it("is idempotent per commandId", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const events = count(core.db, "events");
    const command = messageCommand(threadId);

    const first = core.sink.dispatch(command);
    const second = core.sink.dispatch(command);

    expect(count(core.db, "events")).toBe(events + 2);
    expect(second).toEqual(first);
    expect(count(core.db, "effect_outbox")).toBe(1);
  });

  it("rejects an empty message without writing events, and replays the rejection", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const events = count(core.db, "events");
    const empty = messageCommand(threadId, "   ");

    expect(() => core.sink.dispatch(empty)).toThrow(CommandRejected);
    expect(count(core.db, "events")).toBe(events);
    const receipt = core.db
      .prepare("SELECT status, error FROM command_receipts WHERE command_id = ?")
      .get(empty.commandId);
    expect(receipt).toMatchObject({ status: "rejected", error: "Empty message." });
    expect(() => core.sink.dispatch(empty)).toThrow("Empty message.");
    expect(count(core.db, "events")).toBe(events);
  });

  it("queues a message while a run is active: one run event, no new effect", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId));
    const events = count(core.db, "events");
    const effects = count(core.db, "effect_outbox");

    core.sink.dispatch(messageCommand(threadId, "later"));

    expect(count(core.db, "events")).toBe(events + 1);
    expect(count(core.db, "effect_outbox")).toBe(effects);
  });

  it("rolls everything back when a write fails", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const before = {
      events: count(core.db, "events"),
      receipts: count(core.db, "command_receipts"),
      outbox: count(core.db, "effect_outbox"),
      runs: count(core.db, "projection_runs"),
    };
    core.db.exec("DROP TABLE projection_turn_items");

    expect(() => core.sink.dispatch(messageCommand(threadId))).toThrow();
    expect({
      events: count(core.db, "events"),
      receipts: count(core.db, "command_receipts"),
      outbox: count(core.db, "effect_outbox"),
      runs: count(core.db, "projection_runs"),
    }).toEqual(before);
  });

  it("publishes only after commit, and wakes the worker for effects", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const seen: StoredEvent[] = [];
    let wakes = 0;
    core.bus.on(threadId, (stored) => seen.push(stored));
    core.bus.onEffects(() => (wakes += 1));

    core.sink.dispatch(messageCommand(threadId));

    expect(seen.map((s) => s.event.type)).toEqual(["run.created", "turn-item.updated"]);
    expect(seen[1]!.sequence).toBeGreaterThan(seen[0]!.sequence);
    expect(wakes).toBe(1);
  });

  it("does not publish when the transaction fails", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const seen: StoredEvent[] = [];
    core.bus.on("*", (stored) => seen.push(stored));
    core.db.exec("DROP TABLE projection_turn_items");
    expect(() => core.sink.dispatch(messageCommand(threadId))).toThrow();
    expect(seen).toEqual([]);
  });
});

describe("sink.writeIfRunActive", () => {
  it("drops writes for finished or unknown runs", () => {
    const core = createCore();
    const { threadId } = createThread(core);
    const command = messageCommand(threadId);
    core.sink.dispatch(command);
    const finish = (status: "completed") =>
      core.sink.writeIfRunActive(threadId, command.runId, (run) => ({
        events: [
          {
            type: "run.updated",
            threadId,
            occurredAt: "2026-01-01T00:00:00.000Z",
            payload: { ...run, status },
          },
        ],
      }));

    expect(finish("completed")).toBe(true);
    expect(finish("completed")).toBe(false);
    expect(core.sink.writeIfRunActive(threadId, id("missing"), () => ({ events: [] }))).toBe(false);
  });
});
