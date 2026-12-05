import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { createAcpAdapter } from "@zulv/provider-acp/server/acpAdapter";
import {
  createThread,
  ended,
  id,
  messageCommand,
  runStatus,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";
import { createReplayTransport, loadRecording } from "./replayAgent.ts";

const recording = loadRecording(
  fileURLToPath(new URL("../../../fixtures/drive-agent-session.ndjson", import.meta.url)),
);

let core: Core | undefined;
afterEach(async () => {
  await core?.close();
  core = undefined;
});

describe("replay of a recorded real ACP session", () => {
  it("ingests the approval flow: tool call, permission request, tool update, reply", async () => {
    core = startCore({
      dbPath: ":memory:",
      agents: singleAgent(createAcpAdapter({ connect: () => createReplayTransport(recording) })),
    });
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "hi");
    core.sink.dispatch(command);

    const waiting = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "waiting",
    );
    expect(waiting.runtimeRequests[0]).toMatchObject({
      status: "pending",
      title: "Write probe file",
      options: [
        { optionId: "allow-once", kind: "allow_once" },
        { optionId: "allow-always", kind: "allow_always" },
        { optionId: "reject-once", kind: "reject_once" },
      ],
    });
    expect(waiting.turnItems.find((i) => i.type === "tool_call")).toMatchObject({
      status: "running",
      text: "Write probe file",
      tool: { kind: "execute" },
    });

    core.sink.dispatch({
      type: "runtime-request.respond",
      commandId: id("cmd"),
      threadId,
      requestId: waiting.runtimeRequests[0]!.id,
      optionId: "allow-once",
    });
    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.turnItems.map((i) => [i.type, i.status])).toEqual([
      ["user_message", "completed"],
      ["tool_call", "completed"],
      ["assistant_message", "completed"],
    ]);
    expect(projection.turnItems[2]!.text).toBe("Created the requested probe file.");
  });
});
