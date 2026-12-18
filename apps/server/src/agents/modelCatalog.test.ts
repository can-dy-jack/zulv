import type { ModelData, ModelRow } from "@zulv/models";
import { describe, expect, it } from "vite-plus/test";
import {
  catalogCapabilities,
  catalogEntriesOf,
  createCatalogIndex,
  createModelCatalog,
  normalizeModelKey,
} from "./modelCatalog.ts";

const row = (
  model: string,
  vendor: string,
  name: string,
  over: Partial<ModelRow> = {},
): ModelRow => ({
  model,
  vendor,
  name,
  kind: "chat",
  ...over,
});

const DATA: ModelData = {
  models: [
    row("claude-sonnet-4-5", "anthropic", "Claude Sonnet 4.5", {
      reasoning: true,
      thinkingLevels: ["low", "high"],
      input: ["text", "image", "pdf"],
      output: ["text"],
      contextWindow: 200_000,
      maxOutput: 64_000,
    }),
    row("claude-opus-4-8", "anthropic", "Claude Opus 4.8", {
      contextWindow: 1_000_000,
      maxOutput: 128_000,
    }),
    row("gpt-5", "openai", "GPT-5", { contextWindow: 400_000, maxOutput: 128_000 }),
    row("gpt-5", "openrouter", "GPT-5 (OR)", { contextWindow: 1, maxOutput: 1 }),
    row("anthropic/claude-sonnet-4.5", "openrouter", "Claude Sonnet 4.5 (OR)", {
      contextWindow: 123,
      maxOutput: 45,
    }),
    row("painter", "image-co", "Painter", {
      kind: "image-generation",
      input: ["text"],
      output: ["image"],
      contextWindow: 8192,
    }),
  ],
  aliases: [
    { alias: "claude-sonnet-latest", model: "claude-sonnet-4-5" },
    { alias: "ghost", model: "not-in-the-database" },
  ],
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

describe("catalogEntriesOf", () => {
  const entries = catalogEntriesOf(DATA);

  it("keeps what completion needs, and leaves out what the database does not know", () => {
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
    const opus = entries.find((entry) => entry.id === "claude-opus-4-8");
    expect(opus).not.toHaveProperty("reasoning");
    expect(opus).not.toHaveProperty("input");
  });

  it("adds an alias as its own entry, and drops one that points nowhere", () => {
    expect(entries.find((entry) => entry.id === "claude-sonnet-latest")).toMatchObject({
      provider: "anthropic",
      name: "Claude Sonnet 4.5",
      context: 200_000,
    });
    expect(entries.some((entry) => entry.id === "ghost")).toBe(false);
  });
});

describe("catalog lookup", () => {
  const index = createCatalogIndex(catalogEntriesOf(DATA));
  const find = (query: Parameters<typeof index.lookup>[0]) => index.lookup(query)?.context ?? null;

  it("matches by id, ignoring dates and punctuation", () => {
    expect(find({ id: "claude-sonnet-4-5-20250929", providers: ["anthropic"] })).toBe(200_000);
    expect(find({ id: "claude-sonnet-4.5", providers: ["anthropic"] })).toBe(200_000);
  });

  it("scopes by a vendor prefix", () => {
    expect(find({ id: "openai/gpt-5" })).toBe(400_000);
    expect(find({ id: "openrouter/gpt-5" })).toBe(1);
    expect(find({ id: "openrouter/anthropic/claude-sonnet-4.5" })).toBe(123);
  });

  it("prefers the first-party provider when nothing narrows it down", () => {
    expect(find({ id: "gpt-5" })).toBe(400_000);
  });

  it("looks the whole database over when the prefix names a platform that does not list the model", () => {
    // 前缀是库里有的厂商(openrouter),但 claude-opus-4-8 不在它名下:去掉前缀再找
    expect(find({ id: "openrouter/claude-opus-4-8" })).toBe(1_000_000);
    expect(find({ id: "openrouter/no-such-model" })).toBeNull();
  });

  it("reads Bedrock-style ids: region, maker and the version tail come off", () => {
    expect(find({ id: "amazon-bedrock/us.anthropic.claude-opus-4-8" })).toBe(1_000_000);
    expect(find({ id: "amazon-bedrock/global.anthropic.claude-opus-4-8-v1:0" })).toBe(1_000_000);
    expect(find({ id: "amazon-bedrock/eu.anthropic.claude-sonnet-4-5-20250929-v1:0" })).toBe(
      200_000,
    );
    expect(find({ id: "anthropic.claude-sonnet-4-5-20250929-v1:0" })).toBe(200_000);
    // 不认识的厂商、带点的普通名字都不会被拆
    expect(find({ id: "us.nobody.claude-opus-4-8" })).toBeNull();
    expect(find({ id: "gpt-5.6-luna" })).toBeNull();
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
  it("looks things up in the model database, and is empty without one", () => {
    const catalog = createModelCatalog(DATA);
    expect(catalog.lookup({ id: "openai/gpt-5" })?.context).toBe(400_000);
    expect(catalog.lookup({ id: "claude-sonnet-latest" })?.context).toBe(200_000);
    expect(catalog.size).toBe(catalogEntriesOf(DATA).length);
    expect(createModelCatalog({ models: [], aliases: [] }).lookup({ id: "gpt-5" })).toBeNull();
  });
});
