export type SortDirection = "asc" | "desc";
export interface TableSort {
  readonly column: number;
  readonly direction: SortDirection;
}

/** 点同一列表头:升序 → 降序 → 取消排序;点别的列从升序开始。 */
export function nextSort(current: TableSort | null, column: number): TableSort | null {
  if (current === null || current.column !== column) return { column, direction: "asc" };
  return current.direction === "asc" ? { column, direction: "desc" } : null;
}

/** 把 "1,234"、"$5"、"12.5%"、"−3" 这类单元格读成数字,读不出来返回 null。 */
export function cellNumber(text: string): number | null {
  const cleaned = text
    .trim()
    .replace(/^[-+−]\s*/, (sign) => (sign.startsWith("+") ? "" : "-"))
    .replace(/[$¥€£,\s]/g, "")
    .replace(/%$/, "");
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  return Number(cleaned);
}

/**
 * 按某一列排出行的顺序,返回原行下标。整列(忽略空单元格)都读得出数字就按数值比,否则按文本比(自然排序,
 * 不区分大小写);空单元格始终排在最后;相等时保持原顺序。
 */
export function sortedRowOrder(
  rows: ReadonlyArray<ReadonlyArray<string>>,
  sort: TableSort,
): number[] {
  const values = rows.map((row) => (row[sort.column] ?? "").trim());
  const numbers = values.map((value) => (value === "" ? null : cellNumber(value)));
  const numeric = values.every((value, index) => value === "" || numbers[index] !== null);
  const sign = sort.direction === "asc" ? 1 : -1;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  return values
    .map((_, index) => index)
    .sort((a, b) => {
      const emptyA = values[a] === "";
      const emptyB = values[b] === "";
      if (emptyA || emptyB) return emptyA === emptyB ? a - b : emptyA ? 1 : -1;
      const diff = numeric ? numbers[a]! - numbers[b]! : collator.compare(values[a]!, values[b]!);
      return diff === 0 ? a - b : diff * sign;
    });
}

const flat = (cell: string) => cell.replace(/\s+/g, " ").trim();

/** TSV:单元格里的制表符、换行压成空格,粘到 Excel / Numbers / 表格软件里一格一格对齐。 */
export function toTsv(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  return rows.map((row) => row.map(flat).join("\t")).join("\n");
}

/**
 * CSV 文件(RFC 4180):含逗号、引号、换行的单元格加引号,引号翻倍。下载下来多半是用表格软件打开,
 * 所以开头带 BOM(Excel 才认得 UTF-8,中文不乱码),以 = @ 或 +/- 加非数字开头的单元格前面补一个 '
 * (回复内容不可信,不能让它在表格软件里变成公式)。
 */
export function toCsvFile(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  const guard = (cell: string) => (/^(?:[=@\t\r]|[+-](?![\d.]))/.test(cell) ? `'${cell}` : cell);
  const quote = (cell: string) =>
    /[",\n\r]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
  return `\ufeff${rows.map((row) => row.map((cell) => quote(guard(flat(cell)))).join(",")).join("\r\n")}`;
}

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** 剪贴板里的 text/html:第一行当表头,粘到表格软件、文档里还是一张表。 */
export function toHtml(rows: ReadonlyArray<ReadonlyArray<string>>): string {
  const row = (cells: ReadonlyArray<string>, tag: "th" | "td") =>
    `<tr>${cells.map((cell) => `<${tag}>${escapeHtml(flat(cell))}</${tag}>`).join("")}</tr>`;
  const [head, ...body] = rows;
  return `<table>${head === undefined ? "" : `<thead>${row(head, "th")}</thead>`}<tbody>${body
    .map((cells) => row(cells, "td"))
    .join("")}</tbody></table>`;
}
