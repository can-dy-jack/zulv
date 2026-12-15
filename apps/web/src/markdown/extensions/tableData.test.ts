import { describe, expect, it } from "vite-plus/test";
import { cellNumber, nextSort, sortedRowOrder, toCsvFile, toHtml, toTsv } from "./tableData.ts";

describe("nextSort", () => {
  it("同一列循环 升序 → 降序 → 取消,换列从升序开始", () => {
    const asc = nextSort(null, 1);
    expect(asc).toEqual({ column: 1, direction: "asc" });
    const desc = nextSort(asc, 1);
    expect(desc).toEqual({ column: 1, direction: "desc" });
    expect(nextSort(desc, 1)).toBeNull();
    expect(nextSort(desc, 0)).toEqual({ column: 0, direction: "asc" });
  });
});

describe("cellNumber", () => {
  it("读出千分位、货币、百分号、负号", () => {
    expect(cellNumber("1,234.5")).toBe(1234.5);
    expect(cellNumber("$5")).toBe(5);
    expect(cellNumber("12.5%")).toBe(12.5);
    expect(cellNumber("−3")).toBe(-3);
    expect(cellNumber("+7")).toBe(7);
  });

  it("读不出来的返回 null", () => {
    expect(cellNumber("abc")).toBeNull();
    expect(cellNumber("1.2.3")).toBeNull();
    expect(cellNumber("2024-01-02")).toBeNull();
    expect(cellNumber("")).toBeNull();
  });
});

describe("sortedRowOrder", () => {
  const rows = [
    ["b", "10"],
    ["a", "9"],
    ["c", ""],
    ["A2", "100"],
  ];

  it("整列是数字时按数值比,空单元格始终在最后", () => {
    expect(sortedRowOrder(rows, { column: 1, direction: "asc" })).toEqual([1, 0, 3, 2]);
    expect(sortedRowOrder(rows, { column: 1, direction: "desc" })).toEqual([3, 0, 1, 2]);
  });

  it("文本按自然顺序、不区分大小写比", () => {
    expect(sortedRowOrder(rows, { column: 0, direction: "asc" })).toEqual([1, 3, 0, 2]);
    expect(sortedRowOrder([["v10"], ["v2"], ["V1"]], { column: 0, direction: "asc" })).toEqual([
      2, 1, 0,
    ]);
  });

  it("相等时保持原顺序", () => {
    expect(
      sortedRowOrder(
        [
          ["x", "1"],
          ["y", "1"],
        ],
        { column: 1, direction: "desc" },
      ),
    ).toEqual([0, 1]);
  });
});

describe("toTsv / toCsvFile / toHtml", () => {
  const rows = [
    ["name", "note"],
    ["a,b", 'say "hi"'],
    ["line\nbreak", "tab\there"],
  ];

  it("TSV 把制表符和换行压成空格", () => {
    expect(toTsv(rows)).toBe('name\tnote\na,b\tsay "hi"\nline break\ttab here');
  });

  it("CSV 带 BOM、CRLF,给含逗号、引号的单元格加引号", () => {
    expect(toCsvFile(rows)).toBe('\ufeffname,note\r\n"a,b","say ""hi"""\r\nline break,tab here');
  });

  it("CSV 不让单元格变成公式,负数照常", () => {
    expect(toCsvFile([["=1+1", "@x", "-3", "+5", "-cmd", "- item"]])).toBe(
      "\ufeff'=1+1,'@x,-3,+5,'-cmd,'- item",
    );
  });

  it("HTML 第一行是表头,内容转义", () => {
    expect(toHtml([["a"], ["<b>&"]])).toBe(
      "<table><thead><tr><th>a</th></tr></thead><tbody><tr><td>&lt;b&gt;&amp;</td></tr></tbody></table>",
    );
  });
});
