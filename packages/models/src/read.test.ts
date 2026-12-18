import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { defaultModelsPath, readModelData } from "./read.ts";
import { MODELS_SCHEMA_SQL, MODELS_SCHEMA_VERSION } from "./schema.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function build(
  setup: (db: DatabaseSync) => void,
  options: { version?: string; ignoreChecks?: boolean } = {},
): string {
  const dir = mkdtempSync(join(tmpdir(), "zulv-models-"));
  dirs.push(dir);
  const path = join(dir, "models.sqlite");
  const db = new DatabaseSync(path);
  db.exec(MODELS_SCHEMA_SQL);
  db.prepare("INSERT INTO meta VALUES ('schema_version', ?)").run(
    options.version ?? String(MODELS_SCHEMA_VERSION),
  );
  if (options.ignoreChecks === true) db.exec("PRAGMA ignore_check_constraints = ON");
  setup(db);
  db.close();
  return path;
}

describe("readModelData", () => {
  it("turns a full row into a model, and NULL into 'not there' (never 0 or false)", () => {
    const path = build((db) => {
      db.exec(`
        INSERT INTO models (model, name, vendor, family, kind, status, context_window, max_output, context_windows,
          input_modalities, output_modalities, reasoning, thinking_levels, input_price, output_price,
          cache_read_price, cache_write_price, pricing_json, release_date, source, note, verified_at)
        VALUES ('acme-1', 'Acme 1', 'acme', 'acme', 'chat', 'active', 1000, 100, '[1000,2000]',
          '["text","image","image"]', '["text"]', 1, '["low","high"]', 1, 2, 0.1, 1.25, '{"unit":"image"}',
          '2026-01-01', 'docs', 'hello', '2026-12-17');
        INSERT INTO models (model, name, vendor) VALUES ('bare', 'Bare', 'acme');
        INSERT INTO models (model, name, vendor, reasoning, input_price) VALUES ('half-priced', 'Half', 'acme', 0, 3);
      `);
    });
    const { models } = readModelData(path);
    expect(models.find((model) => model.model === "acme-1")).toEqual({
      model: "acme-1",
      name: "Acme 1",
      vendor: "acme",
      family: "acme",
      kind: "chat",
      status: "active",
      contextWindow: 1000,
      maxOutput: 100,
      contextWindows: [1000, 2000],
      input: ["text", "image"],
      output: ["text"],
      reasoning: true,
      thinkingLevels: ["low", "high"],
      price: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 },
      pricing: { unit: "image" },
      releaseDate: "2026-01-01",
      source: "docs",
      note: "hello",
      verifiedAt: "2026-12-17",
    });
    expect(models.find((model) => model.model === "bare")).toEqual({
      model: "bare",
      name: "Bare",
      vendor: "acme",
      kind: "chat",
    });
    // 只有输入价没有输出价:不算有价格
    const half = models.find((model) => model.model === "half-priced");
    expect(half).not.toHaveProperty("price");
    expect(half?.reasoning).toBe(false);
  });

  it("keeps aliases that point at a model, and drops the rest", () => {
    const path = build((db) => {
      db.exec(`
        INSERT INTO models (model, name, vendor) VALUES ('acme-1', 'Acme 1', 'acme');
        INSERT INTO model_aliases VALUES ('acme-latest', 'acme-1');
      `);
      db.exec("PRAGMA foreign_keys = OFF");
      db.exec("INSERT INTO model_aliases VALUES ('dangling', 'nobody')");
    });
    expect(readModelData(path).aliases).toEqual([{ alias: "acme-latest", model: "acme-1" }]);
  });

  it("survives a row that was broken past the table's own checks", () => {
    const path = build(
      (db) => {
        db.exec(`
          INSERT INTO models (model, name, vendor) VALUES ('ok', 'Ok', 'acme');
          INSERT INTO models (model, name, vendor, kind, status, context_window, input_modalities, thinking_levels,
            input_price, output_price)
          VALUES ('odd', 'Odd', 'acme', 'telepathy', 'sleeping', -5, '["text","smell"]', '[1,"low",""]', -1, 2);
          INSERT INTO models (model, name, vendor) VALUES ('nameless', ' ', 'acme');
        `);
      },
      { ignoreChecks: true },
    );
    const { models } = readModelData(path);
    expect(models.map((model) => model.model)).toEqual(["odd", "ok"]);
    expect(models.find((model) => model.model === "odd")).toEqual({
      model: "odd",
      name: "Odd",
      vendor: "acme",
      kind: "other",
      input: ["text"],
      thinkingLevels: ["low"],
    });
  });

  it("refuses a file from another schema version", () => {
    expect(() => readModelData(build(() => {}, { version: "99" }))).toThrow(/schema version 99/);
  });

  it("opens the file read-only", () => {
    const path = build(() => {});
    readModelData(path);
    const db = new DatabaseSync(path, { readOnly: true });
    expect(() =>
      db.exec("INSERT INTO models (model, name, vendor) VALUES ('x', 'X', 'x')"),
    ).toThrow();
    db.close();
  });
});

describe("the schema", () => {
  it("rejects what the comments forbid", () => {
    const path = build(() => {});
    const db = new DatabaseSync(path);
    const insert = (values: string) =>
      db.exec(
        `INSERT INTO models (model, name, vendor, kind, input_price, input_modalities) VALUES (${values})`,
      );
    expect(() => insert("'Upper', 'x', 'x', 'chat', 1, NULL")).toThrow();
    expect(() => insert("'with[1m]', 'x', 'x', 'chat', 1, NULL")).toThrow();
    expect(() => insert("'a', 'x', 'x', 'telepathy', 1, NULL")).toThrow();
    expect(() => insert("'a', 'x', 'x', 'chat', -1, NULL")).toThrow();
    expect(() => insert("'a', 'x', 'x', 'chat', 1, 'not json'")).toThrow();
    expect(() => insert("'a', 'x', 'x', 'chat', 1, '[\"text\"]'")).not.toThrow();
    db.close();
  });

  it("answers the capability questions through the view", () => {
    const path = build((db) => {
      db.exec(`
        INSERT INTO models (model, name, vendor, kind, input_modalities, output_modalities) VALUES
          ('chat-vision', 'a', 'x', 'chat', '["text","image","pdf"]', '["text"]'),
          ('painter', 'b', 'x', 'image-generation', '["text"]', '["image"]'),
          ('clipper', 'c', 'x', 'video-generation', '["text","image"]', '["video"]'),
          ('listener', 'd', 'x', 'speech-to-text', '["audio"]', '["text"]'),
          ('speaker', 'e', 'x', 'text-to-speech', '["text"]', '["audio"]'),
          ('unknown', 'f', 'x', 'chat', NULL, NULL);
      `);
    });
    const db = new DatabaseSync(path);
    const caps = Object.fromEntries(
      (
        db.prepare("SELECT * FROM model_capabilities").all() as Array<
          Record<string, number | string>
        >
      ).map((row) => [row["model"], row]),
    );
    db.close();
    expect(caps["chat-vision"]).toMatchObject({
      image_input: 1,
      pdf_input: 1,
      multimodal: 1,
      image_output: 0,
    });
    expect(caps["painter"]).toMatchObject({ image_output: 1, multimodal: 0 });
    expect(caps["clipper"]).toMatchObject({ video_output: 1, image_input: 1, multimodal: 1 });
    expect(caps["listener"]).toMatchObject({ audio_input: 1, multimodal: 0 });
    expect(caps["speaker"]).toMatchObject({ audio_output: 1 });
    // 不知道就是都没有(0),不会算出"支持"
    expect(caps["unknown"]).toMatchObject({ image_input: 0, audio_output: 0, multimodal: 0 });
  });
});

describe("the shipped database", () => {
  const path = defaultModelsPath();

  it("is a plain (non-WAL) SQLite file, so it opens read-only without side files", () => {
    const header = readFileSync(path).subarray(0, 20);
    expect(header.subarray(0, 15).toString("latin1")).toBe("SQLite format 3");
    // 第 18、19 字节是写、读的日志模式:1 = 传统日志,2 = WAL
    expect([header[18], header[19]]).toEqual([1, 1]);
  });

  it("was created from the schema in schema.ts, and passes SQLite's own checks", () => {
    const fresh = new DatabaseSync(":memory:");
    fresh.exec(MODELS_SCHEMA_SQL);
    const sql = (db: DatabaseSync) =>
      db
        .prepare("SELECT name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
        .all();
    const shipped = new DatabaseSync(path, { readOnly: true });
    expect(sql(shipped)).toEqual(sql(fresh));
    expect(shipped.prepare("PRAGMA integrity_check").all()).toEqual([{ integrity_check: "ok" }]);
    expect(shipped.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    shipped.close();
    fresh.close();
  });

  it("reads", () => {
    const data = readModelData(path);
    expect(data.models.length).toBeGreaterThan(50);
  });
});
