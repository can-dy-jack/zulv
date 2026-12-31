import { describe, expect, it } from "vite-plus/test";
import { toQuote } from "./quote.ts";

describe("toQuote", () => {
  it("每行加引用前缀", () => {
    expect(toQuote("第一行\n第二行")).toBe("> 第一行\n> 第二行");
  });

  it("去掉首尾空行,段落之间只留一行", () => {
    expect(toQuote("\n\n甲\r\n\r\n\r\n乙\n\n")).toBe("> 甲\n>\n> 乙");
  });

  it("保留代码缩进", () => {
    expect(toQuote("if (a) {\n  b();\n}")).toBe("> if (a) {\n>   b();\n> }");
  });
});
