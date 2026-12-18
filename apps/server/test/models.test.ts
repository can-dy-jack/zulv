import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultModelsPath, readModelData, type ModelRow } from "@zulv/models";
import type { ThreadProjection } from "@zulv/contracts";
import { normalizeModelId } from "@zulv/usage";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { startCore, type Core } from "../src/core.ts";
import {
  createModelBook,
  emptyModelBook,
  findModelsPath,
  loadModelBook,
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

const shipped = readModelData(defaultModelsPath());

describe("the shipped model database", () => {
  it("only has names the price lookup can find (normalized, unique)", () => {
    const names = shipped.models.map((row) => row.model);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(normalizeModelId(name), name).toBe(name);
  });

  it("has sane rows: vendor and name, prices in order, caches priced against the input", () => {
    for (const row of shipped.models) {
      // 核对过的有日期;没有日期的是导入的草稿,note 要写明(待核对清单就是 verified_at 为空的行)
      if (row.verifiedAt === undefined) expect(row.note, row.model).toMatch(/^草稿/);
      else expect(row.verifiedAt, row.model).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(row.source, row.model).toBeTruthy();
      if (row.maxOutput !== undefined && row.contextWindow !== undefined)
        expect(row.maxOutput, row.model).toBeLessThanOrEqual(row.contextWindow);
      if (row.price !== undefined) {
        const { input, output, cacheRead, cacheWrite } = row.price;
        expect(input, row.model).toBeGreaterThan(0);
        expect(output, row.model).toBeGreaterThanOrEqual(input);
        if (cacheRead !== undefined) {
          expect(cacheRead, row.model).toBeGreaterThan(0);
          expect(cacheRead, row.model).toBeLessThan(input);
        }
        if (cacheWrite !== undefined) expect(cacheWrite, row.model).toBeGreaterThanOrEqual(input);
      }
      // 能思考又写了强度的,强度不能是空的;不会思考的不该有强度
      if (row.reasoning === false) expect(row.thinkingLevels, row.model).toBeUndefined();
      if (row.kind === "image-generation") expect(row.output, row.model).toContain("image");
    }
  });

  it("ties the GPT and Claude rows to the published prices and specs", () => {
    const rows = new Map(shipped.models.map((row) => [row.model, row] as const));
    const get = (model: string): ModelRow => {
      const row = rows.get(model);
      if (row === undefined) throw new Error(`${model} is not in the database`);
      return row;
    };
    expect(get("gpt-6.3-astra")).toMatchObject({
      name: "GPT-6.3 Astra",
      vendor: "openai",
      kind: "chat",
      contextWindow: 1_050_000,
      maxOutput: 128_000,
      reasoning: true,
      thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
      price: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
    });
    expect(get("gpt-6.3-astra").input).toContain("image");
    expect(get("gpt-6.1-sol").price).toEqual({
      input: 2,
      output: 10,
      cacheRead: 0.1,
      cacheWrite: 2.5,
    });
    expect(get("gpt-5.5-pro").price).toEqual({ input: 30, output: 180 });
    expect(get("claude-opus-4-8")).toMatchObject({
      vendor: "anthropic",
      contextWindow: 1_000_000,
      price: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    });
    expect(get("gpt-image-2")).toMatchObject({ kind: "image-generation", output: ["image"] });
  });
});

describe("model book", () => {
  it("prices from the shipped database, with efforts, vendor prefixes, dates and 1M suffixes handled", () => {
    const book = loadModelBook(defaultModelsPath());
    expect(book.path).toBe(defaultModelsPath());
    const price = (model: string) => book.resolvePricing(model)?.inputPerMillionUsd;
    expect(price("gpt-6.3-astra")).toBe(8);
    expect(price("GPT-6.3-Astra/xhigh")).toBe(8);
    expect(price("openai/gpt-6.1-sol")).toBe(2);
    expect(price("claude-sonnet-5[1m]")).toBe(2);
    expect(price("claude-haiku-4-5-20251001")).toBe(1);
    expect(price("gpt-5.4-mini-20260317")).toBe(0.75);
    // 别名、没有价格的模型、不在库里的:都是未定价,不猜
    expect(price("opus")).toBeUndefined();
    expect(price("gpt-image-2")).toBeUndefined();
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

  it("runs without data when the file is missing or unreadable, and says so", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(loadModelBook(null)).toBe(emptyModelBook);
    const broken = join(tempDir(), "models.sqlite");
    writeFileSync(broken, "this is not a database");
    expect(loadModelBook(broken)).toBe(emptyModelBook);
    expect(loadModelBook(join(tempDir(), "missing.sqlite"))).toBe(emptyModelBook);
    expect(warn).toHaveBeenCalledTimes(3);
    expect(emptyModelBook.resolvePricing("gpt-6.3-astra")).toBeNull();
    expect(emptyModelBook.data.models).toEqual([]);
  });

  it("finds the file: ZULV_MODELS_DB first, then the one shipped in the source tree", () => {
    const own = join(tempDir(), "models.sqlite");
    writeFileSync(own, "");
    expect(findModelsPath({ ZULV_MODELS_DB: own })).toBe(own);
    expect(findModelsPath({ ZULV_MODELS_DB: join(tempDir(), "nope.sqlite") })).toBe(
      defaultModelsPath(),
    );
    expect(findModelsPath({})).toBe(defaultModelsPath());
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

    const unpriced = await run(emptyModelBook);
    expect(unpriced).toMatchObject({ costUsd: 0, unpricedTokens: 73_543 });
  });
});
