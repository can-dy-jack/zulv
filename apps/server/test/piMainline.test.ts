import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeAnswer, ThreadProjection } from "@zulv/contracts";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { getToolDetail } from "../src/orchestration/projection.ts";
import { updateServerSettings } from "../src/persistence/settings.ts";
import { getSlashCommands } from "../src/provider/slashCommands.ts";
import {
  createThread,
  ended,
  FAKE_PI,
  fakePiAdapter,
  id,
  messageCommand,
  runStatus,
  waitForProjection,
  singleAgent,
} from "./helpers.ts";

const cores: Core[] = [];
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close()));
});

function start(options: Partial<Parameters<typeof startCore>[0]> = {}) {
  const core = startCore({ dbPath: ":memory:", agents: singleAgent(fakePiAdapter()), ...options });
  // 这些用例等第一段文字出现就打断;按段落推送会把没写完的段落压住,所以固定成实时
  updateServerSettings(core.db, { responseStreaming: "realtime" });
  cores.push(core);
  return core;
}

const send = (core: Core, threadId: string, text: string) => {
  const command = messageCommand(threadId, text);
  core.sink.dispatch(command);
  return command;
};

describe("pi provider (fake pi --mode rpc)", () => {
  it("declares that it has no approvals", () => {
    expect(start().agents.list().agents[0]?.capabilities).toEqual({
      approvals: false,
      planMode: "none",
    });
  });

  it("streams a reply and completes the run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hello pi");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.turnItems.map((i) => [i.type, i.status])).toEqual([
      ["user_message", "completed"],
      ["assistant_message", "completed"],
    ]);
    expect(projection.turnItems[1]!.text).toBe("echo: hello pi ");
    expect(projection.runtimeRequests).toEqual([]);
  });

  it("splits reasoning and message into separate items", async () => {
    const core = start();
    const { threadId } = createThread(core);
    send(core, threadId, "think please");

    const projection = await waitForProjection(core, threadId, ended);

    expect(projection.turnItems.map((i) => [i.type, i.status])).toEqual([
      ["user_message", "completed"],
      ["reasoning", "completed"],
      ["assistant_message", "completed"],
    ]);
    expect(projection.turnItems[1]!.text).toBe("hmm let me see ");
  });

  it("runs tools directly (no approval) and shows them in the timeline", async () => {
    const core = start();
    const { threadId, cwd } = createThread(core);
    send(core, threadId, "use a tool");

    const projection = await waitForProjection(core, threadId, ended);

    const tool = projection.turnItems.find((i) => i.type === "tool_call");
    expect(tool).toMatchObject({
      status: "completed",
      text: `write ${join(cwd, "pi-created.txt")}`,
      tool: { kind: "edit", nativeId: "call_1" },
    });
    expect(projection.runtimeRequests).toEqual([]);
    expect(existsSync(join(cwd, "pi-created.txt"))).toBe(true);
  });

  it("shows extension notifications, errors and visible messages in place in the turn", async () => {
    const core = start();
    const { threadId } = createThread(core);
    send(core, threadId, "extnotice");
    const projection = await waitForProjection(core, threadId, ended);
    expect(
      projection.turnItems
        .filter((i) => i.message?.key === "run.agentNotice")
        .map((i) => i.message?.params?.["text"]),
    ).toEqual(["heads up", "Extension guard.ts failed (tool_call): boom", "shown=true"]);
  });

  it("takes the session name an extension gives as the conversation title", async () => {
    // 标题生成器一直没结果:等 agent 自己起标题的那段时间里,扩展给的会话名顶上
    const core = start({
      titleGenerator: () => ({ generate: () => new Promise<string | null>(() => {}) }),
      titleAgentGraceMs: 60_000,
    });
    const { threadId } = createThread(core);
    send(core, threadId, "please rename");
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => p.thread.title === "Named by extension",
    );
    expect(projection.thread.title).toBe("Named by extension");
  });

  it("follows a thinking level pi changed on its own for the next turns", async () => {
    const core = start({
      agents: singleAgent(fakePiAdapter(process.execPath, [FAKE_PI, "--rich"])),
    });
    const { threadId } = createThread(core);
    core.sink.dispatch({
      type: "thread.setModel",
      commandId: id("cmd"),
      threadId,
      modelId: "fake/smart",
    });
    send(core, threadId, "thinkup");
    await waitForProjection(core, threadId, ended);
    const next = send(core, threadId, "again");
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, next.runId) === "completed",
    );
    expect(projection.runs.find((r) => r.id === next.runId)?.thinkingLevel).toBe("high");
  });

  describe("tool calls", () => {
    const toolItem = (p: ThreadProjection, nativeId: string) =>
      p.turnItems.find((i) => i.tool?.nativeId === nativeId)!;

    it("shows the card while the model is still writing the arguments, titled as soon as the path appears", async () => {
      const core = start();
      const { threadId, cwd } = createThread(core);
      const titles: string[] = [];
      core.bus.on(threadId, ({ event }) => {
        if (event.type === "turn-item.updated" && event.payload.type === "tool_call")
          titles.push(event.payload.text);
      });
      send(core, threadId, "use a tool");
      await waitForProjection(core, threadId, ended);
      const unique = titles.filter((title, index) => title !== titles[index - 1]);
      // 先只有工具名,写出半截路径后换标题,参数写完是完整路径
      expect(unique[0]).toBe("write");
      expect(unique.at(-1)).toBe(`write ${join(cwd, "pi-created.txt")}`);
      expect(unique.length).toBeGreaterThanOrEqual(3);
    });

    it("draws a write over an existing file as a change, not a new file", async () => {
      const core = start();
      const { threadId, cwd } = createThread(core);
      writeFileSync(join(cwd, "pi-created.txt"), "old\n");
      send(core, threadId, "use a tool");
      const projection = await waitForProjection(core, threadId, ended);
      expect(toolItem(projection, "call_1").tool?.detail).toEqual({ additions: 1, deletions: 1 });
    });

    it("uses pi's own patch for an edit, with the real line numbers", async () => {
      const core = start();
      const { threadId } = createThread(core);
      send(core, threadId, "edittool");
      const projection = await waitForProjection(core, threadId, ended);
      const item = toolItem(projection, "call_edit");
      expect(item.tool?.detail).toEqual({ additions: 1, deletions: 1 });
      const detail = getToolDetail(core.db, threadId, item.id);
      expect(detail?.blocks[0]).toMatchObject({
        type: "diff",
        patch: "@@ -41,3 +41,3 @@\n a\n-b\n+B\n c",
      });
    });

    it("links a tool called from a codemode script to the call that made it", async () => {
      const core = start();
      const { threadId } = createThread(core);
      send(core, threadId, "nested");
      const projection = await waitForProjection(core, threadId, ended);
      expect(toolItem(projection, "call_code/1").tool).toMatchObject({ parentId: "call_code" });
      expect(toolItem(projection, "call_code").tool?.parentId).toBeUndefined();
    });
  });

  it("shows an image a tool returned as its own assistant message with the picture attached", async () => {
    const core = start();
    const { threadId } = createThread(core);
    send(core, threadId, "use a toolimage");

    const projection = await waitForProjection(core, threadId, ended);

    expect(projection.turnItems.map((i) => [i.type, i.status])).toEqual([
      ["user_message", "completed"],
      ["assistant_message", "completed"],
      ["tool_call", "completed"],
      ["assistant_message", "completed"],
    ]);
    expect(projection.turnItems[3]).toMatchObject({
      text: "",
      attachments: [{ mimeType: "image/png" }],
    });
  });

  it("marks a failing tool call as failed without failing the run", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "use a toolfail");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(projection.turnItems.find((i) => i.type === "tool_call")).toMatchObject({
      status: "failed",
    });
  });

  it("fails the run with the model's error message", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "make an error");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.runs[0]!.error).toBe("model exploded");
    expect(projection.turnItems.at(-1)).toMatchObject({ type: "error", text: "model exploded" });
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
  });

  describe("truncation and automatic retry", () => {
    const notices = (p: ThreadProjection) =>
      p.turnItems
        .filter((i) => i.type === "notice")
        .map((i) => [i.message?.key, i.message?.params, i.status]);

    it("completes a reply cut off at the output limit with a notice after it", async () => {
      const core = start();
      const { threadId } = createThread(core);
      const command = send(core, threadId, "long length");

      const projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("completed");
      expect(projection.turnItems.at(-1)).toMatchObject({
        type: "notice",
        message: { key: "run.outputLimit" },
      });
    });

    it("shows pi waiting to retry, then that the retry went through", async () => {
      const core = start();
      const { threadId } = createThread(core);
      const command = send(core, threadId, "retry please");

      const waiting = await waitForProjection(core, threadId, (p) =>
        p.turnItems.some((i) => i.message?.key === "run.retrying"),
      );
      expect(notices(waiting)).toEqual([
        [
          "run.retrying",
          { error: "529 overloaded", attempt: "1", max: "1", seconds: "1" },
          "running",
        ],
      ]);

      const projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("completed");
      expect(notices(projection)).toEqual([
        ["run.retrySucceeded", { error: "529 overloaded", attempt: "1", max: "1" }, "completed"],
      ]);
      expect(projection.turnItems.at(-1)!.text).toBe("echo: retry please ");
    });

    it("says the retries ran out and fails the run with pi's last error", async () => {
      const core = start();
      const { threadId } = createThread(core);
      const command = send(core, threadId, "retryfail");

      const projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("failed");
      expect(notices(projection)).toEqual([
        ["run.retryFailed", { error: "529 still overloaded", attempt: "2", max: "2" }, "completed"],
      ]);
      expect(projection.runs[0]!.error).toBe("529 still overloaded");
    });

    it("stopping while pi waits to retry cancels the retry", async () => {
      const core = start();
      const { threadId } = createThread(core);
      const command = send(core, threadId, "retrywait");
      await waitForProjection(core, threadId, (p) =>
        p.turnItems.some((i) => i.message?.key === "run.retrying"),
      );
      core.sink.dispatch({
        type: "run.interrupt",
        commandId: id("cmd"),
        threadId,
        runId: command.runId,
      });

      const projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("interrupted");
      expect(notices(projection)).toEqual([
        ["run.retryCancelled", { error: "529 overloaded", attempt: "1", max: "1" }, "completed"],
      ]);
    });
  });

  describe("extension dialogs", () => {
    const waiting = (p: ThreadProjection) => p.runs.some((run) => run.status === "waiting");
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
        requestId: projection.runtimeRequests.find((r) => r.status === "pending")!.id,
        optionId,
        ...(answers === undefined ? {} : { answers }),
      });

    it("asks the user a confirm and hands the answer back to the extension", async () => {
      const core = start();
      const { threadId } = createThread(core);
      const command = send(core, threadId, "show ui");

      let projection = await waitForProjection(core, threadId, waiting);
      expect(projection.runtimeRequests).toMatchObject([
        {
          title: "Allow?",
          status: "pending",
          options: [{ optionId: "submit" }, { optionId: "skip" }],
          questions: [{ key: "answer", prompt: "x", kind: "single", required: true }],
        },
      ]);
      respond(core, projection, "submit", [{ key: "answer", values: ["yes"] }]);

      projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("completed");
      expect(projection.runtimeRequests[0]).toMatchObject({ status: "resolved" });
      expect(projection.turnItems.at(-1)!.text).toBe('ui:{"confirmed":true}');
    });

    it("returns the picked option of a select, and skipping an editor cancels it", async () => {
      const core = start();
      const { threadId } = createThread(core);
      send(core, threadId, "uiselect");
      let projection = await waitForProjection(core, threadId, waiting);
      respond(core, projection, "submit", [{ key: "answer", values: ["1"] }]);
      projection = await waitForProjection(core, threadId, ended);
      expect(projection.turnItems.at(-1)!.text).toBe('ui:{"value":"Block"}');

      send(core, threadId, "uieditor");
      projection = await waitForProjection(core, threadId, waiting);
      expect(projection.runtimeRequests.at(-1)!.questions).toEqual([
        {
          key: "answer",
          kind: "text",
          options: [],
          allowOther: true,
          multiline: true,
          initialText: "line 1\nline 2",
        },
      ]);
      respond(core, projection, "skip");
      projection = await waitForProjection(core, threadId, (p) => p.runs.length === 2 && ended(p));
      expect(projection.turnItems.at(-1)!.text).toBe('ui:{"cancelled":true}');
    });

    it("closes the card when pi gives up waiting on its own", async () => {
      const core = start();
      const { threadId } = createThread(core);
      const command = send(core, threadId, "uitimeout");
      await waitForProjection(core, threadId, waiting);

      // 回合还没结束卡片就收掉了,run 回到 running
      let projection = await waitForProjection(
        core,
        threadId,
        (p) => p.runtimeRequests[0]?.status === "cancelled",
      );
      expect(runStatus(projection, command.runId)).toBe("running");

      projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("completed");
      expect(projection.runtimeRequests[0]).toMatchObject({ status: "cancelled" });
      expect(projection.turnItems.at(-1)!.text).toBe('ui:{"timedOut":true}');
    });

    it("cancels an open dialog when the run is interrupted", async () => {
      const core = start();
      const { threadId } = createThread(core);
      const command = send(core, threadId, "show ui");
      await waitForProjection(core, threadId, waiting);
      core.sink.dispatch({
        type: "run.interrupt",
        commandId: id("cmd"),
        threadId,
        runId: command.runId,
      });

      const projection = await waitForProjection(core, threadId, ended);
      expect(runStatus(projection, command.runId)).toBe("interrupted");
      expect(projection.runtimeRequests[0]).toMatchObject({ status: "cancelled" });
    });
  });

  it("finishes the run when an extension command handles the prompt itself", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, "/ext do it");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
  });

  it("reads pi's commands when the session opens and remembers them for the project", async () => {
    const core = start();
    const { threadId, project } = createThread(core);
    send(core, threadId, "hello");
    await waitForProjection(core, threadId, ended);

    const commands = [
      {
        name: "fix-tests",
        description: "Fix failing tests",
        input: {},
        source: "prompt",
        scope: "project",
      },
      { name: "skill:review", description: "Review code", input: {}, source: "skill" },
      { name: "ext", input: {}, source: "extension" },
    ];
    expect(core.sessions.liveCommands(threadId, "pi")).toEqual(commands);
    expect(getSlashCommands(core.db, "pi", project.id)?.commands).toEqual(commands);
  });

  it("reads pi's commands with a throwaway process when no session is open", async () => {
    const core = start();
    const { project } = createThread(core);

    expect(await core.listSlashCommands({ agentId: "pi", projectId: project.id })).toEqual([
      {
        name: "fix-tests",
        description: "Fix failing tests",
        input: {},
        source: "prompt",
        scope: "project",
      },
      { name: "skill:review", description: "Review code", input: {}, source: "skill" },
      { name: "ext", input: {}, source: "extension" },
    ]);
  });

  it("works with an old pi that has no get_commands", async () => {
    const core = start({
      agents: singleAgent(fakePiAdapter(process.execPath, [FAKE_PI, "--no-commands"])),
    });
    const { threadId, project } = createThread(core);
    const command = send(core, threadId, "hello");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("completed");
    expect(core.sessions.liveCommands(threadId, "pi")).toBeNull();
    expect(getSlashCommands(core.db, "pi", project.id)).toBeNull();
  });

  it("interrupts a streaming run via abort and leaves nothing running", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const command = send(core, threadId, Array.from({ length: 200 }, (_, i) => `w${i}`).join(" "));
    await waitForProjection(core, threadId, (p) =>
      p.turnItems.some((i) => i.type === "assistant_message"),
    );

    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: command.runId,
    });
    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("interrupted");
    expect(projection.turnItems.some((i) => i.status === "running")).toBe(false);
  });

  it("interrupts via the watchdog when pi ignores abort", async () => {
    const core = start({ interruptWatchdogMs: 150 });
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hang on");
    await waitForProjection(core, threadId, (p) =>
      p.turnItems.some((i) => i.type === "assistant_message"),
    );

    core.sink.dispatch({
      type: "run.interrupt",
      commandId: id("cmd"),
      threadId,
      runId: command.runId,
    });
    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("interrupted");
    expect(core.sessions.get(threadId)).toBeUndefined();
  });

  it("fails the run and settles items when pi dies mid-stream, then recovers on the next message", async () => {
    const core = start();
    const { threadId } = createThread(core);
    const crashed = send(core, threadId, "crash now");
    const first = await waitForProjection(core, threadId, ended);
    expect(runStatus(first, crashed.runId)).toBe("failed");
    expect(first.turnItems.some((i) => i.status === "running")).toBe(false);

    const next = send(core, threadId, "again");
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, next.runId) === "completed",
    );
    // pi 没存下崩掉的那次会话,新会话带着此前的对话(包括崩之前说了一半的)继续
    expect(projection.turnItems.at(-1)!.text).toMatch(
      /^echo: Context handoff[\s\S]*User: crash now\n\nAssistant: echo: crash[\s\S]*User message:\nagain $/,
    );
  });

  it("throttles streaming updates", async () => {
    const core = start();
    const { threadId } = createThread(core);
    let updates = 0;
    core.bus.on(threadId, ({ event }) => {
      if (event.type === "turn-item.updated" && event.payload.type === "assistant_message")
        updates += 1;
    });
    send(core, threadId, "long");

    const projection = await waitForProjection(core, threadId, ended);

    expect(projection.turnItems[1]!.text).toBe("x".repeat(3000));
    expect(updates).toBeLessThan(300);
  });

  it("fails the run when pi cannot be started", async () => {
    const core = start({ agents: singleAgent(fakePiAdapter("/definitely/not/pi", [])) });
    const { threadId } = createThread(core);
    const command = send(core, threadId, "hello");

    const projection = await waitForProjection(core, threadId, ended);

    expect(runStatus(projection, command.runId)).toBe("failed");
    expect(projection.runs[0]!.error).toContain("Failed to start the provider");
  });
});
