import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSnapshot, defaultSnapshotPath, type ModelSnapshot } from "@zulv/models";
import type { ThreadProjection } from "@zulv/contracts";
import { normalizeModelId } from "@zulv/usage";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import { createLiveModelCatalog } from "../src/agents/modelCatalog.ts";
import {
  createModelBook,
  findBundledSnapshot,
  loadModelBook,
  readSnapshotFile,
  refreshModelBook,
  writeSnapshotFile,
} from "../src/models/index.ts";
import {
  FAKE_AGENT,
  createThread,
  fakeAgentAdapter,
  messageCommand,
  singleAgent,
  waitForProjection,
} from "./helpers.ts";

const dirs: string[] = [];
const cores: Core[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(cores.splice(0).map((core) => core.close()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "zulv-modelbook-"));
  dirs.push(dir);
  return dir;
};

const shipped = readSnapshotFile(defaultSnapshotPath());

describe("the shipped snapshot", () => {
  it("is there and readable", () => {
    expect(shipped).not.toBeNull();
    expect(findBundledSnapshot({})).toBe(defaultSnapshotPath());
    expect(shipped!.data.models.length).toBeGreaterThan(300);
    expect(shipped!.fallbackPrices.length).toBeGreaterThan(100);
  });

  it("has only unique, normalized names the price lookup can find", () => {
    const names = shipped!.data.models.map((row) => row.model);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(normalizeModelId(name), name).toBe(name);
  });

  it("has sane rows", () => {
    for (const row of shipped!.data.models) {
      expect(row.vendor, row.model).toBeTruthy();
      expect(row.name, row.model).toBeTruthy();
      if (row.maxOutput !== undefined && row.contextWindow !== undefined)
        expect(row.maxOutput, row.model).toBeLessThanOrEqual(row.contextWindow);
      if (row.price !== undefined) {
        expect(row.price.input, row.model).toBeGreaterThan(0);
        expect(row.price.output, row.model).toBeGreaterThan(0);
      }
      if (row.reasoning === false) expect(row.thinkingLevels, row.model).toBeUndefined();
    }
    for (const price of shipped!.fallbackPrices) {
      expect(price.input, price.model).toBeGreaterThan(0);
      expect(price.output, price.model).toBeGreaterThan(0);
    }
  });

  it("has the big makers' current models with their prices and specs", () => {
    const book = loadModelBook({ cachePath: join(tempDir(), "none.json.gz") });
    const price = (model: string) => book.resolvePricing(model)?.inputPerMillionUsd;
    expect(price("claude-sonnet-5")).toBe(2);
    expect(price("claude-opus-4-8")).toBe(5);
    const row = (model: string) => book.data.models.find((item) => item.model === model);
    expect(row("claude-opus-4-8")).toMatchObject({
      vendor: "anthropic",
      kind: "chat",
      contextWindow: 1_000_000,
      price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    });
    expect(row("gpt-6.3-astra")).toMatchObject({
      vendor: "openai",
      price: { input: 8, output: 40 },
    });
  });
});

describe("model book", () => {
  it("prices from the shipped snapshot, with efforts, vendor prefixes, dates and 1M suffixes handled", () => {
    const book = loadModelBook({ cachePath: join(tempDir(), "none.json.gz") });
    expect(book.origin).toMatchObject({ kind: "bundled", fetchedAt: shipped!.fetchedAt });
    const price = (model: string) => book.resolvePricing(model)?.inputPerMillionUsd;
    expect(price("gpt-6.3-astra")).toBe(8);
    expect(price("GPT-6.3-Astra/xhigh")).toBe(8);
    expect(price("openai/gpt-6.1-sol")).toBe(2);
    expect(price("claude-sonnet-5[1m]")).toBe(2);
    expect(price("claude-haiku-4-5-20251001")).toBe(1);
    // 别名、不在库里的:都是未定价,不猜
    expect(price("opus")).toBeUndefined();
    expect(price("gpt-5.5-turbo")).toBeUndefined();
  });

  it("prices an alias like the model it points at", () => {
    const book = createModelBook({
      models: [
        {
          model: "acme-1",
          name: "Acme",
          vendor: "acme",
          kind: "chat",
          price: { input: 3, output: 9 },
        },
      ],
      aliases: [{ alias: "acme-latest", model: "acme-1" }],
    });
    expect(book.resolvePricing("acme-latest")).toEqual({
      inputPerMillionUsd: 3,
      outputPerMillionUsd: 9,
    });
  });

  it("falls back to the other source's price only when the model has no price of its own", () => {
    const book = createModelBook(
      {
        models: [
          {
            model: "acme-1",
            name: "Acme",
            vendor: "acme",
            kind: "chat",
            price: { input: 3, output: 9 },
          },
          { model: "acme-2", name: "Acme 2", vendor: "acme", kind: "chat" },
        ],
        aliases: [],
      },
      [
        { model: "acme-1", input: 99, output: 99 },
        { model: "acme-2", input: 4, output: 8 },
        { model: "other-1", input: 1, output: 2 },
      ],
    );
    expect(book.resolvePricing("acme-1")?.inputPerMillionUsd).toBe(3);
    expect(book.resolvePricing("acme-2")?.inputPerMillionUsd).toBe(4);
    expect(book.resolvePricing("other-1")?.outputPerMillionUsd).toBe(2);
  });

  it("runs without data when there is no snapshot at all, and says so", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const broken = join(tempDir(), "snapshot.json.gz");
    writeFileSync(broken, "this is not a snapshot");
    const book = loadModelBook({ bundledPath: broken });
    expect(book.origin).toEqual({ kind: "empty" });
    expect(loadModelBook({ bundledPath: null }).origin).toEqual({ kind: "empty" });
    expect(warn).toHaveBeenCalledTimes(2);
    expect(book.resolvePricing("gpt-6.3-astra")).toBeNull();
    expect(book.data.models).toEqual([]);
  });

  it("uses the newer of the cache and the bundled snapshot", () => {
    const dir = tempDir();
    const cachePath = join(dir, "cache.json.gz");
    const at = (iso: string): ModelSnapshot => ({
      ...buildSnapshot({}, {}, new Date(iso)),
      data: {
        models: [
          {
            model: "m",
            name: "M",
            vendor: "v",
            kind: "chat",
            price: { input: iso < "2026-06" ? 1 : 2, output: 3 },
          },
        ],
        aliases: [],
      },
    });
    const bundledPath = join(dir, "bundled.json.gz");
    writeSnapshotFile(bundledPath, at("2026-06-01T00:00:00Z"));
    writeSnapshotFile(cachePath, at("2026-01-01T00:00:00Z"));
    expect(loadModelBook({ cachePath, bundledPath }).origin.kind).toBe("bundled");
    writeSnapshotFile(cachePath, at("2026-07-01T00:00:00Z"));
    const book = loadModelBook({ cachePath, bundledPath });
    expect(book.origin.kind).toBe("cache");
    expect(book.resolvePricing("m")?.inputPerMillionUsd).toBe(2);
  });
});

describe("refreshing the model book", () => {
  const modelsDev = {
    reseller: {
      models: {
        "acme/acme-1": { id: "acme/acme-1", name: "Acme 1", canonical_model_id: "acme/acme-1" },
      },
    },
    acme: { models: { "acme-1": { id: "acme-1", name: "Acme 1", cost: { input: 1, output: 4 } } } },
  };
  const litellm = {
    "acme-9": {
      litellm_provider: "openai",
      mode: "chat",
      input_cost_per_token: 5e-6,
      output_cost_per_token: 9e-6,
    },
  };
  const answering =
    (answers: Record<string, unknown>) =>
    async (url: string | URL | Request): Promise<Response> => {
      const body = answers[String(url)];
      return body === undefined
        ? new Response("nope", { status: 500 })
        : new Response(JSON.stringify(body), { status: 200 });
    };
  const oldBook = () => {
    const book = createModelBook();
    book.replace(buildSnapshot({}, {}, new Date("2026-01-01T00:00:00Z")), {
      kind: "bundled",
      fetchedAt: "2026-01-01T00:00:00.000Z",
    });
    return book;
  };
  const urls = {
    dev: "https://models.dev/api.json",
    lite: "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json",
  };

  it("pulls new data when the current is old, swaps it in, saves the cache and tells listeners", async () => {
    const book = oldBook();
    const cachePath = join(tempDir(), "cache", "models.json.gz");
    let changed = 0;
    book.subscribe(() => changed++);
    const catalog = createLiveModelCatalog(book);
    expect(catalog.lookup({ id: "acme-1" })).toBeNull();

    const result = await refreshModelBook(book, {
      cachePath,
      now: () => new Date("2026-01-20T00:00:00Z"),
      fetcher: answering({ [urls.dev]: modelsDev, [urls.lite]: litellm }) as typeof fetch,
    });
    expect(result).toBe("updated");
    expect(changed).toBe(1);
    expect(book.origin).toEqual({ kind: "network", fetchedAt: "2026-01-20T00:00:00.000Z" });
    expect(book.resolvePricing("acme-1")?.inputPerMillionUsd).toBe(1);
    expect(book.resolvePricing("acme-9")?.inputPerMillionUsd).toBe(5);
    // 补全也跟着换了
    expect(catalog.lookup({ id: "acme-1" })?.id).toBe("acme-1");
    expect(readSnapshotFile(cachePath)?.fetchedAt).toBe("2026-01-20T00:00:00.000Z");
  });

  it("leaves fresh data alone, without asking the network", async () => {
    const book = oldBook();
    const fetcher = vi.fn();
    const result = await refreshModelBook(book, {
      now: () => new Date("2026-01-03T00:00:00Z"),
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(result).toBe("fresh");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("keeps what it has when models.dev cannot be reached, and the old fallback prices when only LiteLLM cannot", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const book = oldBook();
    const later = () => new Date("2026-03-01T00:00:00Z");
    expect(
      await refreshModelBook(book, {
        now: later,
        fetcher: answering({ [urls.lite]: litellm }) as typeof fetch,
      }),
    ).toBe("failed");
    expect(book.origin.kind).toBe("bundled");

    expect(
      await refreshModelBook(book, {
        now: later,
        fetcher: answering({ [urls.dev]: modelsDev }) as typeof fetch,
      }),
    ).toBe("updated");
    expect(book.resolvePricing("acme-1")?.inputPerMillionUsd).toBe(1);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it("does not take an empty answer for data", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const book = oldBook();
    const result = await refreshModelBook(book, {
      now: () => new Date("2026-03-01T00:00:00Z"),
      fetcher: answering({ [urls.dev]: {}, [urls.lite]: litellm }) as typeof fetch,
    });
    expect(result).toBe("failed");
    expect(book.origin.kind).toBe("bundled");
  });
});

const idle = (p: ThreadProjection) =>
  p.runs.length > 0 &&
  p.runs.every((r) => !["starting", "running", "waiting", "queued"].includes(r.status));

describe("usage summary prices from the model book", () => {
  it("prices a turn from the book it was started with, and leaves it unpriced without one", async () => {
    const run = async (models: ReturnType<typeof createModelBook>) => {
      const core = startCore({
        dbPath: ":memory:",
        models,
        agents: singleAgent(fakeAgentAdapter(process.execPath, [FAKE_AGENT, "--turn-usage"])),
      });
      cores.push(core);
      const { threadId } = createThread(core);
      core.sink.dispatch(messageCommand(threadId, "hello"));
      await waitForProjection(core, threadId, idle);
      return core.usage.summary({ from: 0, to: Date.now() + 1000, tzOffsetMinutes: 0 }).totals;
    };
    // fake-fast 是测试 agent 的模型名
    const priced = await run(
      createModelBook({
        models: [
          {
            model: "fake-fast",
            name: "Fake",
            vendor: "fake",
            kind: "chat",
            price: { input: 2, output: 10, cacheRead: 0.2 },
          },
        ],
        aliases: [],
      }),
    );
    expect(priced.unpricedTokens).toBe(0);
    expect(priced.costUsd).toBeCloseTo((603 * 2 + 72_448 * 0.2 + 492 * 10) / 1e6, 10);

    const unpriced = await run(createModelBook());
    expect(unpriced).toMatchObject({ costUsd: 0, unpricedTokens: 73_543 });
  });
});
