import { describe, expect, it } from "vite-plus/test";
import { acpSlashCommands } from "./acpCommands.ts";

describe("acpSlashCommands", () => {
  it("保留名字、说明和参数提示;input 为 null 当作不收参数", () => {
    expect(
      acpSlashCommands([
        { name: "review", description: " Review changes ", input: { hint: "branch" } },
        { name: "/init", description: "", input: null },
        { name: "compact", input: {} },
      ]),
    ).toEqual([
      { name: "review", description: "Review changes", input: { hint: "branch" } },
      { name: "init" },
      { name: "compact", input: {} },
    ]);
  });

  it("goal 报成不收参数时补上参数提示,自己报了的不动", () => {
    expect(acpSlashCommands([{ name: "goal", input: null }, { name: "goal" }])).toEqual([
      { name: "goal", input: { hint: "<condition>" } },
      { name: "goal", input: { hint: "<condition>" } },
    ]);
    expect(
      acpSlashCommands([{ name: "goal", input: { hint: "[<objective>|clear|pause|resume]" } }]),
    ).toEqual([{ name: "goal", input: { hint: "[<objective>|clear|pause|resume]" } }]);
  });

  it("没有可用名字的丢掉", () => {
    expect(acpSlashCommands([{ name: "" }, { name: 3 }, {}, { name: " / " }])).toEqual([]);
    expect(acpSlashCommands(null)).toEqual([]);
  });
});
