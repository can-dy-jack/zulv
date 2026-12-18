import { describe, expect, it } from "vite-plus/test";
import {
  buildRow,
  flatten,
  groupEntries,
  isFirstParty,
  keyOf,
  kindOf,
  modelDataFromModelsDev,
  pickPrice,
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
    expect(pickPrice(group("acme-fast"))).toEqual({ input: 1, output: 4, cacheRead: 0.1 });
  });

  it("does not record a 0 cache price: it means 'no separate cache price', not free", () => {
    const raw = {
      ...RAW,
      acme: {
        models: {
          "acme-fast": model({
            id: "acme-fast",
            cost: { input: 1, output: 4, cache_read: 0, cache_write: 0 },
          }),
        },
      },
    };
    expect(
      pickPrice(groupEntries(flatten(raw)).find((group) => group.key === "acme-fast")!),
    ).toEqual({ input: 1, output: 4 });
  });

  it("does not turn a free or subscription 0 from the maker into a price", () => {
    expect(pickPrice(group("acme-old"))).toBeUndefined();
  });

  it("leaves resellers' prices out", () => {
    expect(pickPrice(group("acme-new"))).toBeUndefined();
  });
});

describe("buildRow", () => {
  const groups = groupEntries(flatten(RAW));
  const row = (key: string) => buildRow(groups.find((group) => group.key === key)!);

  it("takes the capabilities and the price of the maker's entry", () => {
    expect(row("acme-fast")).toMatchObject({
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
    });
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
      buildRow(groupEntries(flatten(raw)).find((group) => group.key === key)!),
    );
    // acme 自己写的一对(128000 / 131072)是第一方的值,不跟别的平台拼;但输出比上下文大是写错了,输出不录
    expect(q?.contextWindow).toBe(128_000);
    expect(q).not.toHaveProperty("maxOutput");
    // 没有成对的:输出 5000 比上下文 1000 大,丢掉输出
    expect(r?.contextWindow).toBe(1000);
    expect(r).not.toHaveProperty("maxOutput");
  });

  it("leaves the thinking levels out for a model that does not think", () => {
    const raw = {
      acme: {
        models: {
          "acme-p": model({ id: "acme-p", reasoning: false, canonical_model_id: "acme/acme-p" }),
        },
      },
    };
    const group = groupEntries(flatten(raw))[0]!;
    expect(buildRow(group)).toMatchObject({ reasoning: false });
    expect(buildRow(group)).not.toHaveProperty("thinkingLevels");
  });

  it("marks a deprecated model, and decides the kind from the modalities", () => {
    expect(row("acme-old").status).toBe("deprecated");
    expect(row("pixel-1").kind).toBe("image-generation");
    expect(kindOf("x", ["audio"], ["text"])).toBe("speech-to-text");
    expect(kindOf("x", ["text"], ["audio"])).toBe("text-to-speech");
    expect(kindOf("x", ["text"], ["video"])).toBe("video-generation");
    expect(kindOf("text-embedding-9", ["text"], ["text"])).toBe("embedding");
    expect(kindOf("x", ["text", "image"], ["text", "image"])).toBe("chat");
    expect(kindOf("x", undefined, undefined)).toBe("chat");
  });
});

describe("modelDataFromModelsDev", () => {
  it("makes one row per model, sorted, and leaves out what resellers list on their own", () => {
    const data = modelDataFromModelsDev({
      ...RAW,
      // 平台自己单列的、不知道是谁家的模型(它的名字没在任何 canonical 前缀里出现过)
      gateway: {
        models: { "mystery-1": model({ id: "mystery-1", cost: { input: 1, output: 2 } }) },
      },
    });
    expect(data.models.map((row) => `${row.vendor}/${row.model}`)).toEqual([
      "acme/acme-fast",
      "acme/acme-new",
      "acme/acme-old",
      "pixelco/pixel-1",
    ]);
    expect(data.aliases).toEqual([]);
  });

  it("keeps the model on more platforms when two makers claim the same key", () => {
    const entry = (canonical: string) =>
      model({ id: "twin", canonical_model_id: canonical, cost: { input: 1, output: 2 } });
    const data = modelDataFromModelsDev({
      a: { models: { twin: entry("makerA/twin") } },
      b: { models: { twin: entry("makerB/twin") } },
      c: { models: { twin: entry("makerB/twin") } },
    });
    expect(data.models.map((row) => row.vendor)).toEqual(["makerb"]);
  });

  it("does not keep a dated spelling when the undated model is there with the same price", () => {
    const entry = (id: string, input: number) =>
      model({ id, canonical_model_id: `acme/${id}`, cost: { input, output: 4 } });
    const data = modelDataFromModelsDev({
      acme: {
        models: {
          "acme-m": entry("acme-m", 1),
          "acme-m-20260101": entry("acme-m-20260101", 1),
          "acme-n": entry("acme-n", 1),
          // 带日期的价格不一样:单独留着
          "acme-n-2026-01-01": entry("acme-n-2026-01-01", 2),
        },
      },
    });
    expect(data.models.map((row) => row.model)).toEqual(["acme-m", "acme-n", "acme-n-2026-01-01"]);
  });
});
