import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import type { ThreadProjection } from "@zulv/contracts";
import { startCore, type Core } from "../src/core.ts";
import {
  FAKE_AGENT,
  createThread,
  fakeAgentAdapter,
  messageCommand,
  runStatus,
  singleAgent,
  tempDir,
  waitForProjection,
} from "./helpers.ts";

// 插件的 SessionStart / UserPromptSubmit / Stop 由 zulv 执行(design.md §2.1),对所有 agent 一样。
// fake agent 回复 "echo: <收到的文字>",所以能看到 hook 补的上下文和续轮的内容。

let core: Core;
afterEach(async () => {
  await core?.close();
});

/** hook 脚本:按事件和输入决定输出;Stop 只在第一次要求续轮(在 PLUGIN_DATA 里记一下)。 */
const HOOK = `
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const input = JSON.parse(readFileSync(0, "utf8"));
const event = process.argv[2];
const mode = process.argv[3] ?? "";
if (input.hook_event_name !== event || typeof input.session_id !== "string") process.exit(3);
if (mode === "fail") process.exit(1);
if (mode === "slow") await new Promise((resolve) => setTimeout(resolve, 8000));
if (event === "SessionStart") process.stdout.write(JSON.stringify({ additional_context: "START-CTX" }));
if (event === "UserPromptSubmit") {
  if (input.prompt.includes("forbidden"))
    process.stdout.write(JSON.stringify({ decision: "deny", reason: "No forbidden things." }));
  else process.stdout.write(JSON.stringify({ additional_context: "PROMPT-CTX" }));
}
if (event === "Stop") {
  const marker = process.env.PLUGIN_DATA + "/stopped";
  if (!input.continuation_active && !existsSync(marker)) {
    writeFileSync(marker, "1");
    process.stdout.write(JSON.stringify({ decision: "continue", reason: "Run the tests." }));
  }
}
`;

function makePlugin(name: string, events: Record<string, string>): string {
  const dir = tempDir("ade-hook-plugin-");
  writeFileSync(
    join(dir, "plugin.json"),
    JSON.stringify({ $schema: "https://agent-plugins.org/schemas/1.1.0/plugin.schema.json", name }),
  );
  mkdirSync(join(dir, "hooks"));
  writeFileSync(join(dir, "hooks/hook.mjs"), HOOK);
  writeFileSync(
    join(dir, "hooks.json"),
    JSON.stringify({
      $schema: "https://agent-plugins.org/schemas/1.1.0/hooks.schema.json",
      hooks: Object.fromEntries(
        Object.entries(events).map(([event, mode]) => [
          event,
          [{ command: "node", args: ["${PLUGIN_ROOT}/hooks/hook.mjs", event, mode] }],
        ]),
      ),
    }),
  );
  return dir;
}

async function setup() {
  core = startCore({
    dbPath: ":memory:",
    pluginsRoot: tempDir("ade-plugins-"),
    hookTimeoutMs: 10_000,
    agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT])),
  });
}

async function install(dir: string) {
  core.plugins.install((await core.plugins.preview({ kind: "directory", path: dir })).previewId);
}

const replies = (p: ThreadProjection) =>
  p.turnItems.filter((item) => item.type === "assistant_message").map((item) => item.text);

const idle = (p: ThreadProjection) =>
  p.runs.length > 0 &&
  p.runs.every(
    (run) => run.status === "completed" || run.status === "failed" || run.status === "interrupted",
  );

describe("plugin hooks run by zulv", () => {
  it("adds SessionStart and UserPromptSubmit context, and continues once on Stop", async () => {
    await setup();
    await install(makePlugin("guard", { SessionStart: "", UserPromptSubmit: "", Stop: "" }));
    const { threadId } = createThread(core);
    core.sink.dispatch(messageCommand(threadId, "hello"));
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => p.runs.length === 2 && idle(p),
      20_000,
    );
    expect(projection.runs.map((run) => [run.status, run.origin ?? "user"])).toEqual([
      ["completed", "user"],
      ["completed", "hook"],
    ]);
    const [first, second] = replies(projection);
    expect(first).toContain("hello");
    expect(first).toContain("START-CTX");
    expect(first).toContain("PROMPT-CTX");
    // 续轮不跑 UserPromptSubmit,也不再跑 SessionStart
    expect(second).toContain("Plugin hooks asked you to continue before finishing");
    expect(second).toContain("Run the tests.");
    expect(second).not.toContain("PROMPT-CTX");
    const notice = projection.turnItems.find((item) => item.id === projection.runs[1]!.userItemId);
    expect(notice?.type).toBe("notice");
    expect(notice?.message?.key).toBe("plugin.stopContinued");
    // 运行记录:SessionStart、UserPromptSubmit、两次 Stop
    const runs = core.plugins.hookRuns("guard");
    expect(runs.map((run) => run.event).sort()).toEqual([
      "SessionStart",
      "Stop",
      "Stop",
      "UserPromptSubmit",
    ]);
    expect(runs.every((run) => run.outcome !== "failed")).toBe(true);
  });

  it("does not send a message a UserPromptSubmit hook denies", async () => {
    await setup();
    await install(makePlugin("guard", { UserPromptSubmit: "" }));
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "do the forbidden thing");
    core.sink.dispatch(command);
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "failed",
      20_000,
    );
    expect(replies(projection)).toEqual([]);
    const error = projection.turnItems.find((item) => item.type === "error");
    expect(error?.message).toEqual({
      key: "plugin.promptDenied",
      params: { plugin: "guard", reason: "No forbidden things." },
    });
  });

  it("lets a message through when a hook fails, unless the plugin blocks on failure", async () => {
    await setup();
    await install(makePlugin("flaky", { UserPromptSubmit: "fail" }));
    const { threadId } = createThread(core);
    const first = messageCommand(threadId, "one");
    core.sink.dispatch(first);
    let projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, first.runId) === "completed",
      20_000,
    );
    expect(replies(projection)[0]).toContain("one");
    expect(core.plugins.hookRuns("flaky")[0]?.outcome).toBe("failed");

    core.plugins.setFailClosed("flaky", true);
    const second = messageCommand(threadId, "two");
    core.sink.dispatch(second);
    projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, second.runId) === "failed",
      20_000,
    );
    expect(projection.turnItems.some((item) => item.message?.key === "plugin.hookFailed")).toBe(
      true,
    );
    expect(replies(projection)).toHaveLength(1);
  });

  it("finishes a run at once when the user stops it while Stop hooks run, and does not continue", async () => {
    await setup();
    await install(makePlugin("slow", { Stop: "slow" }));
    const { threadId } = createThread(core);
    const command = messageCommand(threadId, "hi");
    core.sink.dispatch(command);
    // 回复写完了,run 还在运行(等 Stop hook)
    await waitForProjection(core, threadId, (p) => replies(p).some((text) => text.includes("hi")));
    const started = Date.now();
    core.sink.dispatch({
      type: "run.interrupt",
      commandId: `stop-${command.runId}`,
      threadId,
      runId: command.runId,
    });
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "completed",
      5000,
    );
    expect(Date.now() - started).toBeLessThan(3000);
    expect(projection.runs).toHaveLength(1);
  });

  it("runs no hooks for a plugin turned off in the project", async () => {
    await setup();
    await install(makePlugin("guard", { UserPromptSubmit: "" }));
    const { threadId, project } = createThread(core);
    core.plugins.setProject("guard", project.id, false);
    const command = messageCommand(threadId, "forbidden but allowed here");
    core.sink.dispatch(command);
    const projection = await waitForProjection(
      core,
      threadId,
      (p) => runStatus(p, command.runId) === "completed",
      20_000,
    );
    expect(replies(projection)[0]).toContain("forbidden but allowed here");
    expect(core.plugins.hookRuns("guard")).toEqual([]);
  });
});
