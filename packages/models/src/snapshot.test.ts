import { describe, expect, it } from "vite-plus/test";
import { buildSnapshot, keepRetired, parseSnapshot, type ModelSnapshot } from "./snapshot.ts";

const modelsDev = {
  // 转售平台的条目让 acme 成为一个有人引用的厂商
  reseller: {
    models: {
      "acme/acme-1": { id: "acme/acme-1", name: "Acme 1", canonical_model_id: "acme/acme-1" },
    },
  },
  acme: {
    models: {
      "acme-1": {
        id: "acme-1",
        name: "Acme 1",
        cost: { input: 1, output: 4 },
        limit: { context: 1000, output: 100 },
      },
    },
  },
};
const litellm = {
  "acme-2": {
    litellm_provider: "openai",
    mode: "chat",
    input_cost_per_token: 2e-6,
    output_cost_per_token: 6e-6,
  },
};

describe("snapshot", () => {
  it("builds from both sources and survives a JSON round trip", () => {
    const snapshot = buildSnapshot(modelsDev, litellm, new Date("2026-12-18T00:00:00Z"));
    expect(snapshot.fetchedAt).toBe("2026-12-18T00:00:00.000Z");
    expect(snapshot.data.models.map((row) => row.model)).toEqual(["acme-1"]);
    expect(snapshot.fallbackPrices).toEqual([{ model: "acme-2", input: 2, output: 6 }]);
    expect(parseSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it("reads nothing from text that is not a snapshot of this version", () => {
    expect(parseSnapshot("not json")).toBeNull();
    expect(parseSnapshot("[]")).toBeNull();
    expect(parseSnapshot(JSON.stringify({ version: 99 }))).toBeNull();
    const good = buildSnapshot(modelsDev, litellm);
    expect(parseSnapshot(JSON.stringify({ ...good, fetchedAt: "yesterday" }))).toBeNull();
    expect(parseSnapshot(JSON.stringify({ ...good, data: { models: [] } }))).toBeNull();
  });

  it("drops rows that are the wrong shape", () => {
    const good = buildSnapshot(modelsDev, litellm);
    const broken = { ...good, data: { ...good.data, models: [...good.data.models, { model: 3 }] } };
    expect(parseSnapshot(JSON.stringify(broken))?.data.models).toHaveLength(1);
  });

  it("keeps the priced models upstream dropped, marked retired, but not the unpriced ones", () => {
    const previous: ModelSnapshot = {
      ...buildSnapshot(modelsDev, litellm),
      data: {
        models: [
          {
            model: "old-1",
            name: "Old",
            vendor: "acme",
            kind: "chat",
            price: { input: 5, output: 9 },
          },
          { model: "old-2", name: "Old 2", vendor: "acme", kind: "chat" },
          {
            model: "acme-1",
            name: "Acme 1",
            vendor: "acme",
            kind: "chat",
            price: { input: 9, output: 9 },
          },
        ],
        aliases: [{ alias: "old-latest", model: "old-1" }],
      },
      fallbackPrices: [
        { model: "gone-1", input: 1, output: 2 },
        { model: "acme-2", input: 7, output: 7 },
      ],
    };
    const next = buildSnapshot(modelsDev, litellm);
    const merged = keepRetired(previous, next);
    expect(merged.data.models.map((row) => [row.model, row.status])).toEqual([
      ["acme-1", "active"],
      ["old-1", "retired"],
    ]);
    // 新的覆盖旧的
    expect(merged.data.models[0]?.price).toEqual({ input: 1, output: 4 });
    expect(merged.data.aliases).toEqual([{ alias: "old-latest", model: "old-1" }]);
    expect(merged.fallbackPrices.map((entry) => [entry.model, entry.input])).toEqual([
      ["acme-2", 2],
      ["gone-1", 1],
    ]);
    expect(keepRetired(null, next)).toBe(next);
  });

  it("keeps the old price of a model that is still listed but lost its first-party price", () => {
    const previous: ModelSnapshot = {
      ...buildSnapshot(modelsDev, litellm),
      data: {
        models: [
          {
            model: "acme-1",
            name: "Acme 1",
            vendor: "acme",
            kind: "chat",
            price: { input: 9, output: 9 },
          },
        ],
        aliases: [],
      },
    };
    const next = buildSnapshot(
      {
        reseller: modelsDev.reseller,
        acme: { models: { "acme-1": { id: "acme-1", name: "Acme 1" } } },
      },
      {},
    );
    expect(next.data.models[0]?.price).toBeUndefined();
    const merged = keepRetired(previous, next);
    expect(merged.data.models[0]).toMatchObject({ model: "acme-1", status: "active" });
    expect(merged.fallbackPrices).toContainEqual({ model: "acme-1", input: 9, output: 9 });
  });
});
