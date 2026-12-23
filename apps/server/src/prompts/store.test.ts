import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { openDatabase, type Db } from "../persistence/db.ts";
import { ensurePromptsSchema } from "./schema.ts";
import {
  clearPromptGroup,
  createPrompt,
  deletePrompt,
  listPrompts,
  MAX_PROMPT_CONTENT_LENGTH,
  MAX_PROMPT_GROUP_LENGTH,
  MAX_PROMPT_TAG_LENGTH,
  MAX_PROMPT_TAGS,
  MAX_PROMPT_TITLE_LENGTH,
  PromptNotFoundError,
  PromptValidationError,
  recordPromptUse,
  renamePromptGroup,
  updatePrompt,
} from "./store.ts";

let db: Db | null = null;

function freshDb(): Db {
  db = openDatabase(":memory:");
  return db;
}

afterEach(() => {
  db?.close();
  db = null;
});

describe("prompts store", () => {
  it("creates, lists, updates, records usage, and deletes prompts", () => {
    const conn = freshDb();

    const a = createPrompt(
      conn,
      {
        title: "  Code review  ",
        content: "Review this PR carefully.",
        groupName: "  Engineering  ",
        tags: [" #review ", "TypeScript", "REVIEW", "  "],
      },
      "2026-12-23T01:00:00.000Z",
    );
    expect(a.title).toBe("Code review");
    expect(a.groupName).toBe("Engineering");
    expect(a.tags).toEqual(["review", "TypeScript"]);
    expect(a.pinned).toBe(false);
    expect(a.useCount).toBe(0);
    expect(a.lastUsedAt).toBeNull();

    const b = createPrompt(
      conn,
      { content: "Temporary draft without title" },
      "2026-12-23T02:00:00.000Z",
    );
    expect(b.title).toBe("");
    expect(b.groupName).toBe("");
    expect(b.tags).toEqual([]);

    // 最新创建的排在前面
    expect(listPrompts(conn).map((item) => item.id)).toEqual([b.id, a.id]);

    // 使用一次 a 后，a 靠 lastUsedAt 排到 b 前面
    const usedA = recordPromptUse(conn, a.id, "2026-12-23T03:00:00.000Z");
    expect(usedA?.useCount).toBe(1);
    expect(usedA?.lastUsedAt).toBe("2026-12-23T03:00:00.000Z");
    expect(listPrompts(conn).map((item) => item.id)).toEqual([a.id, b.id]);

    // 置顶 b 后，b 排在最前；仅改 pinned 不改变 updatedAt
    const pinnedB = updatePrompt(conn, { id: b.id, pinned: true }, "2026-12-23T04:00:00.000Z");
    expect(pinnedB.pinned).toBe(true);
    expect(pinnedB.updatedAt).toBe(b.updatedAt);
    expect(listPrompts(conn).map((item) => item.id)).toEqual([b.id, a.id]);

    // 修改正文/分组/标签会更新 updatedAt
    const editedB = updatePrompt(
      conn,
      {
        id: b.id,
        title: "Pinned template",
        content: "Updated prompt body",
        groupName: "Writing",
        tags: ["docs", "summary"],
      },
      "2026-12-23T05:00:00.000Z",
    );
    expect(editedB.title).toBe("Pinned template");
    expect(editedB.content).toBe("Updated prompt body");
    expect(editedB.groupName).toBe("Writing");
    expect(editedB.tags).toEqual(["docs", "summary"]);
    expect(editedB.updatedAt).toBe("2026-12-23T05:00:00.000Z");

    // 删除幂等
    deletePrompt(conn, b.id);
    deletePrompt(conn, b.id);
    expect(listPrompts(conn).map((item) => item.id)).toEqual([a.id]);
    expect(recordPromptUse(conn, "missing")).toBeNull();
  });

  it("renames and clears prompt groups safely", () => {
    const conn = freshDb();
    const p1 = createPrompt(conn, { content: "one", groupName: "Dev" });
    const p2 = createPrompt(conn, { content: "two", groupName: "Dev" });
    const p3 = createPrompt(conn, { content: "three", groupName: "Docs" });

    expect(renamePromptGroup(conn, "Dev", "Engineering")).toEqual({ updated: 2 });
    const afterRename = new Map(listPrompts(conn).map((item) => [item.id, item.groupName]));
    expect(afterRename.get(p1.id)).toBe("Engineering");
    expect(afterRename.get(p2.id)).toBe("Engineering");
    expect(afterRename.get(p3.id)).toBe("Docs");

    expect(clearPromptGroup(conn, "Engineering")).toEqual({ updated: 2 });
    const afterClear = new Map(listPrompts(conn).map((item) => [item.id, item.groupName]));
    expect(afterClear.get(p1.id)).toBe("");
    expect(afterClear.get(p2.id)).toBe("");
    expect(afterClear.get(p3.id)).toBe("Docs");

    expect(() => renamePromptGroup(conn, "  ", "Valid")).toThrow(PromptValidationError);
    expect(() => renamePromptGroup(conn, "Docs", "  ")).toThrow(PromptValidationError);
  });

  it("validates title, content, group, and tag constraints", () => {
    const conn = freshDb();

    expect(() => createPrompt(conn, { content: "   \n\t  " })).toThrow(PromptValidationError);
    expect(() =>
      createPrompt(conn, { title: "x".repeat(MAX_PROMPT_TITLE_LENGTH + 1), content: "ok" }),
    ).toThrow(PromptValidationError);
    expect(() =>
      createPrompt(conn, { content: "x".repeat(MAX_PROMPT_CONTENT_LENGTH + 1) }),
    ).toThrow(PromptValidationError);
    expect(() =>
      createPrompt(conn, { content: "ok", groupName: "g".repeat(MAX_PROMPT_GROUP_LENGTH + 1) }),
    ).toThrow(PromptValidationError);
    expect(() =>
      createPrompt(conn, { content: "ok", tags: ["t".repeat(MAX_PROMPT_TAG_LENGTH + 1)] }),
    ).toThrow(PromptValidationError);
    expect(() =>
      createPrompt(conn, {
        content: "ok",
        tags: Array.from({ length: MAX_PROMPT_TAGS + 1 }, (_, i) => `tag-${i}`),
      }),
    ).toThrow(PromptValidationError);

    expect(() => updatePrompt(conn, { id: "does-not-exist", title: "hi" })).toThrow(
      PromptNotFoundError,
    );

    const created = createPrompt(conn, { content: "valid" });
    expect(() => updatePrompt(conn, { id: created.id, content: "   " })).toThrow(
      PromptValidationError,
    );
  });

  it("migrates legacy prompts table without group_name and tags columns", () => {
    const legacy = new DatabaseSync(":memory:");
    try {
      legacy.exec(`
        CREATE TABLE prompts (
          prompt_id TEXT PRIMARY KEY,
          title TEXT NOT NULL DEFAULT '',
          content TEXT NOT NULL,
          pinned INTEGER NOT NULL DEFAULT 0,
          use_count INTEGER NOT NULL DEFAULT 0,
          last_used_at TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO prompts (prompt_id, title, content, pinned, use_count, last_used_at, created_at, updated_at)
        VALUES ('p-old', 'Legacy', 'Old body', 1, 3, NULL, '2026-12-23T01:00:00.000Z', '2026-12-23T01:00:00.000Z');
      `);
      ensurePromptsSchema(legacy);
      const items = listPrompts(legacy);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        id: "p-old",
        title: "Legacy",
        content: "Old body",
        groupName: "",
        tags: [],
        pinned: true,
        useCount: 3,
      });
    } finally {
      legacy.close();
    }
  });
});
