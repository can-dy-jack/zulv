import { describe, expect, it } from "vite-plus/test";
import { promptWords } from "../src/usage/promptWords.ts";
import { createCore, createThread, id, messageCommand, tempDir } from "./helpers.ts";

function send(core: ReturnType<typeof createCore>, text: string, parallelGroup?: string) {
  const { project } = createThread(core, tempDir());
  const threadId = id("thread");
  core.sink.dispatch({
    type: "thread.create",
    commandId: id("cmd"),
    threadId,
    projectId: project.id,
    title: "t",
    ...(parallelGroup === undefined ? {} : { parallelGroup }),
  });
  core.sink.dispatch(messageCommand(threadId, text));
  return threadId;
}

const countOf = (result: ReturnType<typeof promptWords>, word: string) =>
  result.words.find((item) => item.word === word)?.count;

describe("promptWords", () => {
  it("segments Chinese prompts into words", () => {
    const core = createCore();
    send(core, "帮我重构这个页面的组件，再做一个提示词词云统计");
    send(core, "页面报错了");
    const result = promptWords(core.db);
    expect(result.prompts).toBe(2);
    expect(countOf(result, "页面")).toBe(2);
    for (const word of ["重构", "组件", "提示词", "词云", "统计", "报错"])
      expect(countOf(result, word), word).toBe(1);
    expect(countOf(result, "这个")).toBeUndefined();
  });

  it("counts one send once across parallel attempts and forks", () => {
    const core = createCore();
    send(core, "部署", "group-1");
    send(core, "部署", "group-1");
    // 分支复制的历史:内容和发送时间都和原件一样
    const original = send(core, "缓存");
    const copy = send(core, "占位");
    core.db
      .prepare(
        `UPDATE projection_turn_items SET payload_json =
           (SELECT payload_json FROM projection_turn_items WHERE thread_id = ?)
         WHERE thread_id = ?`,
      )
      .run(original, copy);
    const result = promptWords(core.db);
    expect(result.prompts).toBe(2);
    expect(countOf(result, "部署")).toBe(1);
    expect(countOf(result, "缓存")).toBe(1);
  });

  it("limits to recent days", () => {
    const core = createCore();
    send(core, "回滚");
    const later = Date.now() + 10 * 86_400_000;
    expect(promptWords(core.db, 7, later).prompts).toBe(0);
    expect(promptWords(core.db, 30, later).prompts).toBe(1);
  });
});
