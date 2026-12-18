import { describe, expect, it } from "vite-plus/test";
import {
  allowanceLevel,
  fetchGoAllowances,
  goAllowanceProbeOf,
  parseGoAllowances,
} from "./goAllowance.ts";

const model = (
  id: string,
  limit: number | null,
  input: number,
  output: number,
  cacheRead?: number,
  type = "chat",
) => ({
  id,
  type,
  cost: {
    text: {
      input: { price: input, ...(cacheRead === undefined ? {} : { cache: { read: cacheRead } }) },
      output: { price: output },
    },
  },
  go: { monthly_usage: limit === null ? null : { go: limit, "go-plus": limit * 4 } },
});

describe("parseGoAllowances", () => {
  const list = {
    data: [
      model("kimi-k3", 15, 3, 15, 0.3),
      model("deepseek-v4-pro", 15, 0.66, 1.98, 0.022),
      model("hy4-flash", 100, 0.07, 0.281, 0.003),
      model("no-cache-price", 60, 1, 2),
      model("beam-contributor", null, 0, 0),
      model("jev-1.14", 10, 0.042, 0, undefined, "decision"),
    ],
  };

  it("estimates requests per 5 hours from the Go limit and a typical request's price", () => {
    const result = parseGoAllowances(list);
    expect(result?.get("opencode-go/kimi-k3")).toEqual({ level: "heavy", requestsPer5h: 118 });
    expect(result?.get("opencode-go/deepseek-v4-pro")).toEqual({
      level: "moderate",
      requestsPer5h: 1091,
    });
    expect(result?.get("opencode-go/hy4-flash")?.level).toBe("light");
  });

  it("falls back to the input price when there is no cache price", () => {
    expect(parseGoAllowances(list)?.get("opencode-go/no-cache-price")?.requestsPer5h).toBe(
      Math.round((0.2 * 60) / ((35_000 * 1 + 1_000 * 2) / 1_000_000)),
    );
  });

  it("skips free, non-chat and unpriced models", () => {
    const keys = [...(parseGoAllowances(list)?.keys() ?? [])];
    expect(keys).not.toContain("opencode-go/beam-contributor");
    expect(keys).not.toContain("opencode-go/jev-1.14");
  });

  it("returns null for anything unexpected or empty", () => {
    expect(parseGoAllowances(null)).toBeNull();
    expect(parseGoAllowances({ data: "x" })).toBeNull();
    expect(parseGoAllowances({ data: [] })).toBeNull();
    expect(parseGoAllowances({ data: [model("free", null, 0, 0)] })).toBeNull();
  });
});

describe("allowanceLevel", () => {
  it("splits into heavy, moderate and light", () => {
    expect(allowanceLevel(0)).toBe("heavy");
    expect(allowanceLevel(299)).toBe("heavy");
    expect(allowanceLevel(300)).toBe("moderate");
    expect(allowanceLevel(1499)).toBe("moderate");
    expect(allowanceLevel(1500)).toBe("light");
  });
});

describe("fetchGoAllowances", () => {
  it("parses a successful response", async () => {
    const result = await fetchGoAllowances(async () =>
      Response.json({ data: [model("kimi-k3", 15, 3, 15, 0.3)] }),
    );
    expect(result?.size).toBe(1);
  });

  it("returns null on an HTTP error, a network failure or a bad body", async () => {
    expect(await fetchGoAllowances(async () => new Response("no", { status: 500 }))).toBeNull();
    expect(
      await fetchGoAllowances(async () => {
        throw new Error("offline");
      }),
    ).toBeNull();
    expect(await fetchGoAllowances(async () => new Response("not json"))).toBeNull();
  });
});

describe("goAllowanceProbeOf", () => {
  it("applies to opencode only", () => {
    expect(goAllowanceProbeOf({ id: "opencode", command: ["opencode", "acp"] })).toBeTypeOf(
      "function",
    );
    expect(goAllowanceProbeOf({ id: "codex", command: ["codex"] })).toBeUndefined();
  });
});
