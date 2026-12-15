import { describe, expect, it } from "vite-plus/test";
import { parsePlanCommand } from "./planCommand.ts";

describe("parsePlanCommand", () => {
  it("只有命令是空串,带说明返回说明", () => {
    expect(parsePlanCommand("/plan")).toBe("");
    expect(parsePlanCommand("  /PLAN  add a cache \n for search ")).toBe(
      "add a cache \n for search",
    );
  });

  it("不是这条命令返回 null", () => {
    expect(parsePlanCommand("/planner")).toBeNull();
    expect(parsePlanCommand("please /plan")).toBeNull();
  });
});
