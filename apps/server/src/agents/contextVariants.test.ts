import type { AgentModel, AgentModelState } from "@zulv/contracts";
import { describe, expect, it } from "vite-plus/test";
import { pickerModels } from "./agentModels.ts";
import {
  contextVariantBase,
  foldContextVariants,
  foldedVariantIds,
  modelForContext,
} from "./contextVariants.ts";

const model = (id: string, patch: Partial<AgentModel> = {}): AgentModel => ({
  id,
  name: id,
  ...patch,
});

const list = [
  model("default", { capabilities: { thinkingLevels: [{ id: "low" }] } }),
  model("opus"),
  model("opus[1m]", { capabilities: { thinkingLevels: [{ id: "high" }] } }),
  model("sonnet[1m]"),
  model("haiku"),
];

describe("contextVariantBase", () => {
  it("认 [1m] 后缀", () => {
    expect(contextVariantBase("opus[1m]")).toBe("opus");
    expect(contextVariantBase("claude-sonnet-5[1M]")).toBe("claude-sonnet-5");
    expect(contextVariantBase("opus")).toBeNull();
    expect(contextVariantBase("[1m]")).toBeNull();
  });
});

describe("foldContextVariants", () => {
  it("成对的折成一项,基础模型的信息优先,缺的用 1M 版本补", () => {
    const folded = foldContextVariants(list);
    expect(folded.map((entry) => entry.id)).toEqual(["default", "opus", "sonnet[1m]", "haiku"]);
    expect(folded[1]!.capabilities).toEqual({
      thinkingLevels: [{ id: "high" }],
      contextWindow: 200_000,
      contextWindows: [200_000, 1_000_000],
    });
  });

  it("1M 版本学到的 Ultracode 能力带给折叠项,基础模型自己有就用自己的", () => {
    const withVariant = (variant: boolean, base?: boolean) =>
      foldContextVariants([
        model("opus", base === undefined ? {} : { capabilities: { ultracode: base } }),
        model("opus[1m]", { capabilities: { ultracode: variant } }),
      ])[0]!.capabilities?.ultracode;
    expect(withVariant(true)).toBe(true);
    expect(withVariant(true, false)).toBe(false);
    expect(withVariant(false)).toBe(false);
  });

  it("基础模型本来就是 1M 时不折", () => {
    const models = [
      model("opus", { capabilities: { contextWindow: 1_000_000 } }),
      model("opus[1m]"),
    ];
    expect(foldContextVariants(models)).toEqual(models);
  });

  it("id 对不上时按显示名配对(别名被改成真实模型名)", () => {
    const aliased = [
      model("haiku", { name: "deepseek-v4.1-flash" }),
      model("deepseek-v4.1-flash[1m]"),
    ];
    const folded = foldContextVariants(aliased);
    expect(folded.map((entry) => entry.id)).toEqual(["haiku"]);
    expect(folded[0]!.capabilities?.contextWindows).toEqual([200_000, 1_000_000]);
    expect(modelForContext(aliased, "haiku", 1_000_000)).toBe("deepseek-v4.1-flash[1m]");
    expect(modelForContext(aliased, "deepseek-v4.1-flash[1m]", 200_000)).toBe("haiku");
  });

  it("显示名有多个匹配时不猜", () => {
    const ambiguous = [model("a", { name: "x" }), model("b", { name: "x" }), model("x[1m]")];
    expect(foldContextVariants(ambiguous)).toEqual(ambiguous);
  });

  it("没有基础模型的 [1m] 保持原样", () => {
    expect(foldContextVariants([model("sonnet[1m]")])).toEqual([model("sonnet[1m]")]);
  });
});

describe("modelForContext", () => {
  it("按选的大小在两者之间挑", () => {
    expect(modelForContext(list, "opus", 1_000_000)).toBe("opus[1m]");
    expect(modelForContext(list, "opus", 200_000)).toBe("opus");
    expect(modelForContext(list, "opus[1m]", 200_000)).toBe("opus");
  });

  it("没选大小、不成对、大小不是两档时保持原样", () => {
    expect(modelForContext(list, "opus", undefined)).toBe("opus");
    expect(modelForContext(list, "haiku", 1_000_000)).toBe("haiku");
    expect(modelForContext(list, "sonnet[1m]", 1_000_000)).toBe("sonnet[1m]");
    expect(modelForContext(list, "opus", 64_000)).toBe("opus");
  });
});

describe("pickerModels", () => {
  const state = (patch: Partial<AgentModelState>): AgentModelState => ({
    fetched: { models: list, currentId: "default", fetchedAt: "2026-01-01T00:00:00.000Z" },
    hidden: [],
    custom: [],
    favorites: [],
    order: [],
    ...patch,
  });

  it("选择器里折叠,收藏跟着换成基础模型", () => {
    const picked = pickerModels(state({ favorites: ["opus[1m]", "opus"] }));
    expect(picked.models.map((entry) => entry.id)).toEqual([
      "default",
      "opus",
      "sonnet[1m]",
      "haiku",
    ]);
    expect(picked.favorites).toEqual(["opus"]);
  });

  it("基础模型被隐藏时 1M 版本保持独立", () => {
    const picked = pickerModels(state({ hidden: ["opus"] }));
    expect(picked.models.map((entry) => entry.id)).toContain("opus[1m]");
  });
});

describe("foldedVariantIds", () => {
  it("并掉的 1M 版本对应到基础模型", () => {
    expect(foldedVariantIds(list)).toEqual(new Map([["opus[1m]", "opus"]]));
    expect(foldedVariantIds([model("haiku", { name: "x" }), model("x[1m]")])).toEqual(
      new Map([["x[1m]", "haiku"]]),
    );
  });
});
