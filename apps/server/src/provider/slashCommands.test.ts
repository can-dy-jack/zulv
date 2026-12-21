import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../persistence/db.ts";
import {
  getSlashCommands,
  isSlashCommandsFresh,
  MAX_SLASH_COMMANDS,
  normalizeSlashCommands,
  saveSlashCommands,
} from "./slashCommands.ts";

describe("normalizeSlashCommands", () => {
  it("去掉前导 /,丢掉空名字、带空白和重名的,保留参数提示", () => {
    expect(
      normalizeSlashCommands([
        { name: "/review", description: " Review ", input: { hint: " focus " } },
        { name: "review", description: "dup" },
        { name: "two words" },
        { name: "" },
        { name: "init", input: {} },
        { name: "plain" },
      ]),
    ).toEqual([
      { name: "review", description: "Review", input: { hint: "focus" } },
      { name: "init", input: {} },
      { name: "plain" },
    ]);
  });

  it("带上命令的来源和级别", () => {
    expect(
      normalizeSlashCommands([{ name: "a", source: "skill", scope: "project" }, { name: "b" }]),
    ).toEqual([{ name: "a", source: "skill", scope: "project" }, { name: "b" }]);
  });

  it("截短太长的说明,丢掉太长的名字,最多留 MAX_SLASH_COMMANDS 条", () => {
    const [long] = normalizeSlashCommands([{ name: "x", description: "d".repeat(1000) }]);
    expect(long!.description!.length).toBeLessThan(310);
    expect(normalizeSlashCommands([{ name: "n".repeat(65) }])).toEqual([]);
    const many = Array.from({ length: MAX_SLASH_COMMANDS + 5 }, (_, i) => ({ name: `c${i}` }));
    expect(normalizeSlashCommands(many)).toHaveLength(MAX_SLASH_COMMANDS);
  });
});

describe("saveSlashCommands / getSlashCommands", () => {
  it("按 (agent, 项目) 记下整份列表和读到的时间,没记过是 null", () => {
    const db = openDatabase(":memory:");
    expect(getSlashCommands(db, "claude", "p1")).toBeNull();
    saveSlashCommands(
      db,
      "claude",
      "p1",
      [{ name: "review", input: { hint: "focus" } }],
      "2026-01-01T00:00:00.000Z",
    );
    saveSlashCommands(db, "claude", "p2", []);
    expect(getSlashCommands(db, "claude", "p1")).toEqual({
      commands: [{ name: "review", input: { hint: "focus" } }],
      checkedAt: "2026-01-01T00:00:00.000Z",
    });
    expect(getSlashCommands(db, "claude", "p2")?.commands).toEqual([]);
    expect(getSlashCommands(db, "codex", "p1")).toBeNull();
    saveSlashCommands(db, "claude", "p1", [{ name: "init" }]);
    expect(getSlashCommands(db, "claude", "p1")?.commands).toEqual([{ name: "init" }]);
  });

  it("5 分钟内读过的算新近的", () => {
    const now = Date.parse("2026-01-01T00:10:00.000Z");
    expect(isSlashCommandsFresh("2026-01-01T00:06:00.000Z", now)).toBe(true);
    expect(isSlashCommandsFresh("2026-01-01T00:04:59.000Z", now)).toBe(false);
  });
});
