import { describe, expect, it } from "vite-plus/test";
import { createCore, createThread } from "../../test/helpers.ts";
import { loadProjection } from "../orchestration/projection.ts";
import { createIngestor } from "./ingestor.ts";

describe("ingestor prompt suggestions", () => {
  it("stores the agent's suggestion on the thread, withdraws it, and ignores another agent's", () => {
    const core = createCore();
    const ingestor = createIngestor({ db: core.db, sink: core.sink });
    const { threadId } = createThread(core);
    const suggestion = () => loadProjection(core.db, threadId)!.thread.promptSuggestion;

    ingestor.promptSuggestion(threadId, "claude", "Now add tests");
    expect(suggestion()).toBe("Now add tests");

    ingestor.promptSuggestion(threadId, "claude", null);
    expect(suggestion()).toBeUndefined();

    // the thread's agent is the one that counts
    const agentId = loadProjection(core.db, threadId)!.thread.agentId;
    if (agentId !== undefined) {
      ingestor.promptSuggestion(threadId, `${agentId}-old`, "stale");
      expect(suggestion()).toBeUndefined();
    }
  });
});
