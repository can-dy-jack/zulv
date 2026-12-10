import { describe, expect, it } from "vite-plus/test";
import { openDatabase } from "../persistence/db.ts";
import {
  catalogCapabilities,
  createCatalogIndex,
  createModelCatalog,
  normalizeModelKey,
  slimCatalog,
} from "./modelCatalog.ts";

const RAW = {
  anthropic: {
    models: {
      "claude-sonnet-4-5": {
        id: "claude-sonnet-4-5",
        name: "Claude Sonnet 4.5",
        reasoning: true,
        reasoning_options: [{ type: "toggle" }, { type: "effort", values: ["low", "high"] }],
        modalities: { input: ["text", "image", "pdf", "weird"], output: ["text"] },
        limit: { context: 200_000, output: 64_000 },
      },
      "claude-opus-4-8": {
        id: "claude-opus-4-8",
        name: "Claude Opus 4.8",
        limit: { context: 1_000_000, output: 128_000 },
      },
    },
  },
  openai: {
    models: {
      "gpt-5": { id: "gpt-5", name: "GPT-5", limit: { context: 400_000, output: 128_000 } },
    },
  },
  openrouter: {
    models: {
      "gpt-5": { id: "gpt-5", name: "GPT-5 (OR)", limit: { context: 1, output: 1 } },
      "anthropic/claude-sonnet-4.5": {
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5 (OR)",
        limit: { context: 123, output: 45 },
      },
    },
  },
  "image-co": {
    models: {
      painter: {
        id: "painter",
        name: "Painter",
        modalities: { input: ["text"], output: ["image"] },
        limit: { context: 8192, output: 0 },
      },
    },
  },
};

describe("normalizeModelKey", () => {
  it("drops dates, tags, effort suffixes and punctuation differences", () => {
    expect(normalizeModelKey("claude-sonnet-4-5-20250929")).toBe("claude-sonnet-4-5");
    expect(normalizeModelKey("gpt-4o-2024-08-06")).toBe("gpt-4o");
    expect(normalizeModelKey("Claude 3.5 Sonnet:beta")).toBe("claude-3-5-sonnet");
    expect(normalizeModelKey("gpt-5.2[medium]")).toBe("gpt-5-2");
    expect(normalizeModelKey("gemini-pro-latest")).toBe("gemini-pro");
  });
});

describe("slimCatalog", () => {
  it("keeps what completion needs and drops what it cannot read", () => {
    const entries = slimCatalog(RAW);
    expect(entries.find((entry) => entry.id === "claude-sonnet-4-5")).toEqual({
      provider: "anthropic",
      id: "claude-sonnet-4-5",
      name: "Claude Sonnet 4.5",
      reasoning: true,
      efforts: ["low", "high"],
      input: ["text", "image", "pdf"],
      output: ["text"],
      context: 200_000,
      maxOutput: 64_000,
    });
    expect(entries.find((entry) => entry.id === "painter")).not.toHaveProperty("maxOutput");
    expect(slimCatalog(null)).toEqual([]);
    expect(slimCatalog({ x: { models: 3 } })).toEqual([]);
  });
});

describe("catalog lookup", () => {
  const index = createCatalogIndex(slimCatalog(RAW));
  const find = (query: Parameters<typeof index.lookup>[0]) => index.lookup(query)?.context ?? null;

  it("matches by id, ignoring dates and punctuation", () => {
    expect(find({ id: "claude-sonnet-4-5-20250929", providers: ["anthropic"] })).toBe(200_000);
    expect(find({ id: "claude-sonnet-4.5", providers: ["anthropic"] })).toBe(200_000);
  });

  it("scopes by a models.dev provider prefix", () => {
    expect(find({ id: "openai/gpt-5" })).toBe(400_000);
    expect(find({ id: "openrouter/gpt-5" })).toBe(1);
    expect(find({ id: "openrouter/anthropic/claude-sonnet-4.5" })).toBe(123);
  });

  it("prefers the first-party provider when nothing narrows it down", () => {
    expect(find({ id: "gpt-5" })).toBe(400_000);
  });

  it("is limited to the hinted providers", () => {
    expect(find({ id: "gpt-5", providers: ["anthropic"] })).toBeNull();
  });

  it("matches aliases by display name or the version in the description", () => {
    expect(find({ id: "opus", name: "Claude Opus 4.8", providers: ["anthropic"] })).toBe(1_000_000);
    expect(
      find({
        id: "default",
        name: "Default (recommended)",
        description: "Opus 4.8 with 1M context · Most capable",
        providers: ["anthropic"],
      }),
    ).toBe(1_000_000);
  });

  it("does not guess from generic ids or an unknown model", () => {
    expect(find({ id: "default" })).toBeNull();
    expect(find({ id: "fast", name: "Fast" })).toBeNull();
    expect(find({ id: "no-such-model" })).toBeNull();
  });

  it("turns an entry into capabilities", () => {
    const entry = index.lookup({ id: "claude-sonnet-4-5" })!;
    expect(catalogCapabilities(entry)).toEqual({
      contextWindow: 200_000,
      maxOutput: 64_000,
      input: ["text", "image", "pdf"],
      output: ["text"],
      reasoning: true,
      thinkingLevels: [{ id: "low" }, { id: "high" }],
    });
    expect(catalogCapabilities(index.lookup({ id: "painter" })!).output).toEqual(["image"]);
  });
});

describe("createModelCatalog", () => {
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it("downloads once, stores it, and reuses the stored copy after a restart", async () => {
    const db = openDatabase(":memory:");
    let calls = 0;
    let clock = 1_000;
    const catalog = createModelCatalog({
      db,
      now: () => clock,
      fetch: async () => (calls++, response(RAW)),
    });
    expect(catalog.size).toBe(0);
    expect(await catalog.refresh()).toBe(true);
    expect(await catalog.refresh()).toBe(false);
    expect(calls).toBe(1);
    expect(catalog.lookup({ id: "openai/gpt-5" })?.context).toBe(400_000);

    const again = createModelCatalog({ db, now: () => clock, fetch: async () => response(RAW) });
    expect(again.lookup({ id: "openai/gpt-5" })?.context).toBe(400_000);

    clock += 8 * 24 * 60 * 60 * 1000;
    expect(await catalog.refresh()).toBe(false);
  });

  it("keeps the old copy and does not throw when the download fails", async () => {
    const db = openDatabase(":memory:");
    const good = createModelCatalog({ db, fetch: async () => response(RAW) });
    await good.refresh();
    const bad = createModelCatalog({
      db,
      fetch: async () => response({}, 500),
    });
    expect(await bad.refresh({ force: true })).toBe(false);
    expect(bad.lookup({ id: "openai/gpt-5" })?.context).toBe(400_000);
    const broken = createModelCatalog({
      db: openDatabase(":memory:"),
      fetch: async () => {
        throw new Error("offline");
      },
    });
    expect(await broken.refresh()).toBe(false);
    expect(broken.size).toBe(0);
  });
});
