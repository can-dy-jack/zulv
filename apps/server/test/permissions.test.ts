import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RuntimeMode, ThreadProjection } from "@zulv/contracts";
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

function start(flags: string[] = []) {
  const core = startCore({
    dbPath: ":memory:",
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, ...flags])),
  });
  cores.push(core);
  return core;
}

const setMode = (core: Core, threadId: string, runtimeMode: RuntimeMode) =>
  core.sink.dispatch({
    type: "thread.setRuntimeMode",
    commandId: id("cmd"),
    threadId,
    runtimeMode,
  });

const settled = (p: ThreadProjection) =>
  p.runs.length > 0 &&
  p.runs.every((run) => !["starting", "running", "waiting", "queued"].includes(run.status));

const replies = (p: ThreadProjection) =>
  p.turnItems.filter((item) => item.type === "assistant_message").map((item) => item.text);

describe("permission modes (fake ACP agent)", () => {
  it("new threads start supervised: the write request waits for the user", async () => {
    const core = start();
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "please write"));
    const projection = await waitForProjection(core, threadId, (p) =>
      p.runs.some((run) => run.status === "waiting"),
    );
    expect(projection.thread.runtimeMode).toBe("approval-required");
    expect(projection.runtimeRequests).toMatchObject([{ status: "pending" }]);
  });

  it("full access approves the request without asking", async () => {
    const core = start();
    const { threadId, cwd } = createThread(core);
    setMode(core, threadId, "full-access");
    core.sink.dispatch(messageCommand(threadId, "please write"));
    const projection = await waitForProjection(core, threadId, settled);
    expect(projection.runs[0]).toMatchObject({ status: "completed" });
    expect(projection.runtimeRequests).toEqual([]);
    expect(existsSync(join(cwd, "a.txt"))).toBe(true);
    expect(projection.turnItems.find((item) => item.type === "tool_call")).toMatchObject({
      status: "completed",
    });
  });

  it("auto-accept edits approves a file change inside the thread's folder", async () => {
    const core = start();
    const { threadId, cwd } = createThread(core);
    setMode(core, threadId, "auto-accept-edits");
    core.sink.dispatch(messageCommand(threadId, "please write"));
    const projection = await waitForProjection(core, threadId, settled);
    expect(projection.runs[0]).toMatchObject({ status: "completed" });
    expect(projection.runtimeRequests).toEqual([]);
    expect(existsSync(join(cwd, "a.txt"))).toBe(true);
  });

  it("changing the mode applies to the live session's next request", async () => {
    const core = start();
    const { threadId, cwd } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    await waitForProjection(core, threadId, settled);
    setMode(core, threadId, "full-access");
    core.sink.dispatch(messageCommand(threadId, "please write"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => settled(p) && p.runs.length === 2,
    );
    expect(projection.runtimeRequests).toEqual([]);
    expect(existsSync(join(cwd, "a.txt"))).toBe(true);
  });

  it("switches the agent's own session mode when it declares one, and back again", async () => {
    const core = start(["--modes"]);
    const { threadId } = createThread(core);
    setMode(core, threadId, "full-access");
    core.sink.dispatch(messageCommand(threadId, "one"));
    let projection = await waitForProjection(core, threadId, settled);
    expect(replies(projection).at(-1)).toContain("echo<mode:bypassPermissions>:");

    setMode(core, threadId, "auto-accept-edits");
    core.sink.dispatch(messageCommand(threadId, "two"));
    projection = await waitForProjection(core, threadId, (p) => settled(p) && p.runs.length === 2);
    expect(replies(projection).at(-1)).toContain("echo<mode:acceptEdits>:");

    // 受监督对应 agent 的 default,不带模式标记
    setMode(core, threadId, "approval-required");
    core.sink.dispatch(messageCommand(threadId, "three"));
    projection = await waitForProjection(core, threadId, (p) => settled(p) && p.runs.length === 3);
    expect(replies(projection).at(-1)).toContain("echo:");
  });

  it("smart-approve: 从会话声明的模式学习,切过去 agent 真的切了", async () => {
    const core = start(["--smart-approve"]);
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "one"));
    await waitForProjection(core, threadId, settled);
    // 开会话时从声明的模式里学到了 smart-approve(agent_id 是适配器的 "acp")
    const learned = core.db
      .prepare("SELECT smart_approve FROM agent_models WHERE agent_id = ?")
      .get("acp") as { smart_approve: string | null };
    expect(learned.smart_approve).toBe("true");

    setMode(core, threadId, "smart-approve");
    core.sink.dispatch(messageCommand(threadId, "two"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => settled(p) && p.runs.length === 2,
    );
    expect(projection.thread.runtimeMode).toBe("smart-approve");
    expect(replies(projection).at(-1)).toContain("<mode:smart-approve>");
  });

  it("keeps working when the agent does not know the mode", async () => {
    // 没有 --modes:agent 不声明任何模式,只有客户端策略
    const core = start();
    const { threadId } = createThread(core);
    setMode(core, threadId, "full-access");
    core.sink.dispatch(messageCommand(threadId, "plain"));
    const projection = await waitForProjection(core, threadId, settled);
    expect(
      projection.turnItems.some(
        (item) => item.type === "notice" && item.message?.key === "run.runtimeModeFailed",
      ),
    ).toBe(false);
    expect(projection.runs[0]).toMatchObject({ status: "completed" });
  });

  it("warns once when the mode switch persists into the agent's global settings (fx-style)", async () => {
    const core = start(["--modes", "--mode-persists"]);
    const { threadId } = createThread(core);
    setMode(core, threadId, "full-access");
    core.sink.dispatch(messageCommand(threadId, "one"));
    let projection = await waitForProjection(core, threadId, settled);
    const persisted = (p: ThreadProjection) =>
      p.turnItems.filter(
        (item) => item.type === "notice" && item.message?.key === "run.runtimeModePersisted",
      );
    expect(persisted(projection)).toHaveLength(1);
    expect(persisted(projection)[0]?.message?.params).toMatchObject({ mode: "full-access" });

    // 模式没再变,第二轮不重复提示
    core.sink.dispatch(messageCommand(threadId, "two"));
    projection = await waitForProjection(core, threadId, (p) => settled(p) && p.runs.length === 2);
    expect(persisted(projection)).toHaveLength(1);
  });

  it("does not warn about global persistence without the agent opting in", async () => {
    const core = start(["--modes"]);
    const { threadId } = createThread(core);
    setMode(core, threadId, "full-access");
    core.sink.dispatch(messageCommand(threadId, "one"));
    const projection = await waitForProjection(core, threadId, settled);
    expect(
      projection.turnItems.some(
        (item) => item.type === "notice" && item.message?.key === "run.runtimeModePersisted",
      ),
    ).toBe(false);
  });
});
