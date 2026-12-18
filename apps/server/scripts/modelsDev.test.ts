import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  MODELS_SCHEMA_SQL,
  MODELS_SCHEMA_VERSION,
  readModelData,
  type ModelData,
} from "@zulv/models";
import { describe, expect, it } from "vite-plus/test";
import {
  buildDraft,
  flatten,
  groupEntries,
  isFirstParty,
  keyOf,
  kindOf,
  pickPrice,
  planImport,
  writeDrafts,
} from "./modelsDev.ts";

const model = (over: Record<string, unknown>) => ({
  name: "Acme Fast",
  limit: { context: 128_000, output: 8_000 },
  modalities: { input: ["text", "image"], output: ["text"] },
  reasoning: true,
  reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["low", "high"] }],
  release_date: "2026-05-01",
  knowledge: "2025-12",
  ...over,
});

// acme 自己的平台(没有 canonical)、三个转售平台(一个是 0 价的订阅套餐)、一个不相干的模型
const RAW = {
  acme: {
    models: {
      "acme-fast": model({ id: "acme-fast", cost: { input: 1, output: 4, cache_read: 0.1 } }),
      "acme-old": model({ id: "acme-old", status: "deprecated", cost: { input: 0, output: 0 } }),
    },
  },
  resellerA: {
    models: {
      "acme/acme-fast": model({
        id: "acme/acme-fast",
        canonical_model_id: "acme/acme-fast",
        cost: { input: 1.4, output: 5.6 },
      }),
      "acme-new": model({
        id: "acme-new",
        name: "Acme New",
        canonical_model_id: "acme/acme-new",
        cost: { input: 2, output: 8 },
        limit: { context: 200_000, output: 16_000 },
      }),
    },
  },
  resellerB: {
    models: {
      "acme-fast": model({
        id: "acme-fast",
        canonical_model_id: "acme/acme-fast",
        cost: { input: 1.2, output: 4.8 },
        limit: { context: 128_000, output: 8_000 },
      }),
      "acme-new": model({
        id: "acme-new",
        name: "Acme New",
        canonical_model_id: "acme/acme-new",
        cost: { input: 3, output: 12 },
        limit: { context: 200_000, output: 16_000 },
      }),
    },
  },
  "acme-coding-plan": {
    models: {
      "acme-new": model({
        id: "acme-new",
        name: "Acme New",
        canonical_model_id: "acme/acme-new",
        cost: { input: 0, output: 0 },
        limit: { context: 200_000, output: 16_000 },
      }),
    },
  },
  painter: {
    models: {
      "Pixel-1:free": {
        id: "Pixel-1:free",
        name: "Pixel 1",
        canonical_model_id: "pixelco/Pixel-1",
        modalities: { input: ["text"], output: ["image"] },
        cost: { input: 5, output: 5 },
      },
      "pixel-embed-2": {
        id: "pixel-embed-2",
        name: "Embed",
        modalities: { input: ["text"], output: ["text"] },
      },
    },
  },
};

const NONE: ModelData = { models: [], aliases: [] };

describe("flatten / groupEntries", () => {
  it("keeps what the database can use and reads cost, limits, modalities and efforts", () => {
    const entry = flatten(RAW).find((item) => item.provider === "acme" && item.id === "acme-fast")!;
    expect(entry).toMatchObject({
      name: "Acme Fast",
      canonical: "acme/acme-fast",
      cost: { input: 1, output: 4, cacheRead: 0.1 },
      context: 128_000,
      maxOutput: 8_000,
      input: ["text", "image"],
      output: ["text"],
      reasoning: true,
      efforts: ["low", "high"],
      releaseDate: "2026-05-01",
      deprecated: false,
    });
    expect(flatten(null)).toEqual([]);
    expect(flatten({ x: { models: 3 } })).toEqual([]);
  });

  it("merges the maker's own entry (no canonical id) with the resellers' copies of the same model", () => {
    const groups = groupEntries(flatten(RAW));
    const fast = groups.find((group) => group.key === "acme-fast")!;
    expect(fast.vendor).toBe("acme");
    expect(fast.entries.map((entry) => entry.provider).sort()).toEqual([
      "acme",
      "resellerA",
      "resellerB",
    ]);
  });

  it("lowercases the key and drops the :free tag", () => {
    expect(keyOf("Pixel-1:free")).toBe("pixel-1");
    expect(keyOf("Claude-Sonnet-5[1m]")).toBe("claude-sonnet-5");
    const pixel = groupEntries(flatten(RAW)).find((group) => group.vendor === "pixelco");
    expect(pixel?.key).toBe("pixel-1");
  });
});

describe("isFirstParty", () => {
  it("accepts the maker and its regional site, but not resellers or subscription plans", () => {
    expect(isFirstParty("acme", "acme")).toBe(true);
    expect(isFirstParty("acme", "acme-cn")).toBe(true);
    expect(isFirstParty("acme", "acme-coding-plan")).toBe(false);
    expect(isFirstParty("acme", "acme-token-plan-cn")).toBe(false);
    expect(isFirstParty("acme", "openrouter")).toBe(false);
    expect(isFirstParty("acme", "notacme")).toBe(false);
  });
});

describe("pickPrice", () => {
  const groups = groupEntries(flatten(RAW));
  const group = (key: string) => groups.find((item) => item.key === key)!;

  it("takes the maker's own price when there is one", () => {
    expect(pickPrice(group("acme-fast"))).toEqual({
      price: { input: 1, output: 4, cacheRead: 0.1 },
      note: "价格取自 acme",
    });
  });

  it("does not record a 0 cache price: it means 'no separate cache price', not free", () => {
    const raw = {
      acme: {
        models: {
          "acme-z": model({
            id: "acme-z",
            cost: { input: 1, output: 4, cache_read: 0, cache_write: 0 },
          }),
        },
      },
    };
    const group = groupEntries(flatten(raw))[0]!;
    expect(pickPrice(group).price).toEqual({ input: 1, output: 4 });
  });

  it("does not turn a free or subscription 0 from the maker into a price", () => {
    const result = pickPrice(group("acme-old"));
    expect(result.price).toBeUndefined();
    expect(result.note).toContain("0");
  });

  it("leaves resellers' prices out unless asked, and then uses the middle one without the 0 plan", () => {
    const off = pickPrice(group("acme-new"));
    expect(off.price).toBeUndefined();
    expect(off.note).toContain("没录");
    const on = pickPrice(group("acme-new"), true);
    // 2 和 3 两个转售价(0 价的订阅套餐不算),居中取靠前的那个
    expect(on.price).toEqual({ input: 2, output: 8 });
    expect(on.note).toContain("转售平台");
  });
});

describe("buildDraft", () => {
  const groups = groupEntries(flatten(RAW));
  const draft = (key: string, resellerPrices = false) =>
    buildDraft(
      groups.find((group) => group.key === key)!,
      "2026-12-18",
      resellerPrices,
    );

  it("is a draft: no verification date, a note saying so, and the capabilities of the maker's entry", () => {
    const row = draft("acme-fast");
    expect(row).toMatchObject({
      model: "acme-fast",
      vendor: "acme",
      name: "Acme Fast",
      kind: "chat",
      status: "active",
      contextWindow: 128_000,
      maxOutput: 8_000,
      input: ["text", "image"],
      reasoning: true,
      thinkingLevels: ["low", "high"],
      price: { input: 1, output: 4, cacheRead: 0.1 },
      releaseDate: "2026-05-01",
      knowledgeCutoff: "2025-12",
      source: "models.dev (import draft)",
    });
    expect(row.verifiedAt).toBeUndefined();
    expect(row.note).toMatch(/^草稿:2026-12-18 从 models\.dev 导入/);
  });

  it("takes the context and the output limit from the same entry, so the output never exceeds the context", () => {
    const raw = {
      acme: {
        models: { "acme-q": model({ id: "acme-q", limit: { context: 128_000, output: 131_072 } }) },
      },
      other: {
        models: {
          "acme-q": model({
            id: "acme-q",
            canonical_model_id: "acme/acme-q",
            limit: { context: 131_072, output: 131_072 },
          }),
          "acme-r": model({
            id: "acme-r",
            canonical_model_id: "acme/acme-r",
            limit: { context: 1000 },
          }),
        },
      },
      third: {
        models: {
          "acme-r": model({
            id: "acme-r",
            canonical_model_id: "acme/acme-r",
            limit: { output: 5000 },
          }),
        },
      },
    };
    const [q, r] = ["acme-q", "acme-r"].map((key) =>
      buildDraft(
        groupEntries(flatten(raw)).find((group) => group.key === key)!,
        "2026-12-18",
      ),
    );
    // acme 自己写的一对(128000 / 131072)是第一方的值,不跟别的平台拼;但输出比上下文大是写错了,输出不录
    expect(q?.contextWindow).toBe(128_000);
    expect(q).not.toHaveProperty("maxOutput");
    // 没有成对的:输出 5000 比上下文 1000 大,丢掉输出
    expect(r?.contextWindow).toBe(1000);
    expect(r).not.toHaveProperty("maxOutput");
  });

  it("marks a deprecated model, and decides the kind from the modalities", () => {
    expect(draft("acme-old").status).toBe("deprecated");
    expect(draft("pixel-1").kind).toBe("image-generation");
    expect(kindOf("x", ["audio"], ["text"])).toBe("speech-to-text");
    expect(kindOf("x", ["text"], ["audio"])).toBe("text-to-speech");
    expect(kindOf("x", ["text"], ["video"])).toBe("video-generation");
    expect(kindOf("text-embedding-9", ["text"], ["text"])).toBe("embedding");
    expect(kindOf("x", ["text", "image"], ["text", "image"])).toBe("chat");
    expect(kindOf("x", undefined, undefined)).toBe("chat");
  });
});

describe("planImport", () => {
  const importedOn = "2026-12-18";

  it("imports a whole vendor, and leaves the rows that are already there alone", () => {
    const current: ModelData = {
      models: [{ model: "acme-fast", name: "Mine", vendor: "acme", kind: "chat" }],
      aliases: [],
    };
    const plan = planImport(RAW, current, { vendors: ["acme"], importedOn });
    expect(plan.rows.map((row) => row.model)).toEqual(["acme-new", "acme-old"]);
    expect(plan.existing).toEqual(["acme-fast"]);
  });

  it("imports what an agent reported that the database cannot find, and reports what models.dev lacks too", () => {
    const plan = planImport(RAW, NONE, {
      importedOn,
      queries: [
        { id: "resellerA/acme/acme-fast" },
        { id: "acme-new", name: "Acme New" },
        { id: "no-such-model" },
      ],
    });
    expect(plan.rows.map((row) => row.model).sort()).toEqual(["acme-fast", "acme-new"]);
    expect(plan.unmatched).toEqual(["no-such-model"]);
  });

  it("does not import what the database can already find", () => {
    const current: ModelData = {
      models: [{ model: "acme-new", name: "Acme New", vendor: "acme", kind: "chat" }],
      aliases: [],
    };
    const plan = planImport(RAW, current, { importedOn, queries: [{ id: "acme-new" }] });
    expect(plan.rows).toEqual([]);
    expect(plan.unmatched).toEqual([]);
  });

  it("adds an alias for a platform's own spelling of an id, and only when it would not be found otherwise", () => {
    const raw = {
      acme: { models: { "acme-fast": model({ id: "acme-fast", cost: { input: 1, output: 4 } }) } },
      bedrock: {
        models: {
          "apac.acme.acme-fast-v1:0": model({
            id: "apac.acme.acme-fast-v1:0",
            canonical_model_id: "acme/acme-fast",
          }),
        },
      },
    };
    const plan = planImport(raw, NONE, {
      importedOn,
      queries: [{ id: "bedrock/apac.acme.acme-fast-v1:0" }, { id: "acme-fast" }],
    });
    expect(plan.rows.map((row) => row.model)).toEqual(["acme-fast"]);
    expect(plan.aliases).toEqual([
      { alias: "bedrock/apac.acme.acme-fast-v1:0", model: "acme-fast" },
    ]);
  });

  it("does not start a row for a dated spelling whose undated model is there, and only adds an alias when needed", () => {
    const raw = {
      acme: {
        models: {
          "acme-fast-20260101": model({ id: "acme-fast-20260101", cost: { input: 1, output: 4 } }),
        },
      },
    };
    const current: ModelData = {
      models: [{ model: "acme-fast", name: "Acme Fast", vendor: "acme", kind: "chat" }],
      aliases: [],
    };
    // 日期写法本来就认得出来:不用导入,也不用别名
    const found = planImport(raw, current, { importedOn, queries: [{ id: "acme-fast-20260101" }] });
    expect(found.rows).toEqual([]);
    expect(found.aliases).toEqual([]);
    // 平台的写法认不出来时,别名指向不带日期的那个
    const odd = planImport(raw, current, {
      importedOn,
      queries: [{ id: "x.acme-fast-20260101-v1:0" }],
    });
    expect(odd.unmatched).toEqual(["x.acme-fast-20260101-v1:0"]);
  });

  it("keeps the model on more platforms when two makers claim the same key", () => {
    const raw = {
      one: { models: { x: model({ id: "x", canonical_model_id: "makerone/shared" }) } },
      two: { models: { y: model({ id: "y", canonical_model_id: "makertwo/shared" }) } },
      three: { models: { z: model({ id: "z", canonical_model_id: "makertwo/shared" }) } },
    };
    const plan = planImport(raw, NONE, { importedOn, vendors: ["makerone", "makertwo"] });
    expect(plan.rows.map((row) => row.vendor)).toEqual(["makertwo"]);
    expect(plan.conflicts).toHaveLength(1);
  });
});

describe("writeDrafts", () => {
  it("writes drafts into a database with the real schema, and the reader reads them back", () => {
    const dir = mkdtempSync(join(tmpdir(), "zulv-import-"));
    try {
      const path = join(dir, "models.sqlite");
      const db = new DatabaseSync(path);
      db.exec("PRAGMA foreign_keys = ON");
      db.exec(MODELS_SCHEMA_SQL);
      db.prepare("INSERT INTO meta VALUES ('schema_version', ?)").run(
        String(MODELS_SCHEMA_VERSION),
      );
      const plan = planImport(RAW, NONE, {
        vendors: ["acme", "pixelco"],
        importedOn: "2026-12-18",
      });
      writeDrafts(db, { ...plan, aliases: [{ alias: "acme-latest", model: "acme-fast" }] });
      // 再写一遍会撞主键:整个事务回滚,不留半截
      expect(() => writeDrafts(db, plan)).toThrow();
      db.close();
      const data = readModelData(path);
      expect(data.models.map((row) => row.model)).toEqual([
        "acme-fast",
        "acme-new",
        "acme-old",
        "pixel-1",
      ]);
      expect(
        data.models.every((row) => row.verifiedAt === undefined && row.note?.startsWith("草稿")),
      ).toBe(true);
      expect(data.models.find((row) => row.model === "acme-fast")).toMatchObject({
        thinkingLevels: ["low", "high"],
        price: { input: 1, output: 4, cacheRead: 0.1 },
      });
      expect(data.aliases).toEqual([{ alias: "acme-latest", model: "acme-fast" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
