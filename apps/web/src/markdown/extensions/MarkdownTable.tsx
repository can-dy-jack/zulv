import { ArrowDown, ArrowUp, ArrowUpDown, Download, ListRestart } from "lucide-react";
import {
  Children,
  createContext,
  isValidElement,
  useContext,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
} from "react";
import { useTranslation } from "../../i18n/index.ts";
import { Button } from "../../ui/Button.tsx";
import { CopyIcon } from "../../ui/CopyIcon.tsx";
import { saveBlob } from "../../ui/saveBlob.ts";
import { useCopied } from "../../ui/useCopied.ts";
import { MarkdownBlockContext } from "../markdownContext.ts";
import styles from "./MarkdownTable.module.css";
import { nextSort, sortedRowOrder, toCsvFile, toHtml, toTsv, type TableSort } from "./tableData.ts";

interface HastNode {
  readonly type?: string;
  readonly tagName?: string;
  readonly value?: string;
  readonly children?: ReadonlyArray<HastNode> | undefined;
}

type WithNode<T extends keyof React.JSX.IntrinsicElements> = ComponentProps<T> & {
  readonly node?: HastNode | undefined;
};

const textOf = (node: HastNode): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");
const elementsOf = (node: HastNode | undefined, tagName?: string): HastNode[] =>
  (node?.children ?? []).filter(
    (child) => child.type === "element" && (tagName === undefined || child.tagName === tagName),
  );

interface TableState {
  /** 能排序时是表头那一行的单元格(按列顺序),不能排序时为空。 */
  readonly headers: ReadonlyArray<HastNode>;
  readonly sort: TableSort | null;
  readonly onSort: (column: number) => void;
}

const TableContext = createContext<TableState>({ headers: [], sort: null, onSort: () => {} });

/** 读渲染后的表格(当前显示的顺序);公式只取可见的那份,不要 MathML 里重复的一份。 */
function readRows(table: HTMLTableElement): string[][] {
  return Array.from(table.rows, (row) =>
    Array.from(row.cells, (cell) => {
      const clone = cell.cloneNode(true) as HTMLElement;
      clone
        .querySelectorAll(".katex-mathml, [data-sort-icon]")
        .forEach((element) => element.remove());
      return clone.textContent ?? "";
    }),
  );
}

/**
 * 表格:自带一层滚动容器(样式在 styles.css 的 .md-table)。悬停时右上角浮出操作:复制(同时写 TSV 和 HTML,
 * 粘到表格软件、文档里还是一张表)、下载 CSV,排过序时多一个"恢复原顺序";点表头按该列排序(只改显示,
 * 不改消息原文),复制和下载都按当前显示的顺序。流式输出中的表格还在增长,先不给这些操作。
 */
export function MarkdownTable({ node, children, ...props }: WithNode<"table">) {
  const { t } = useTranslation();
  const { live } = useContext(MarkdownBlockContext);
  const [copied, copy] = useCopied();
  const [sort, setSort] = useState<TableSort | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const sortable = !live && elementsOf(elementsOf(node, "tbody")[0], "tr").length > 1;
  const headers = useMemo(
    () => (sortable ? elementsOf(elementsOf(elementsOf(node, "thead")[0], "tr")[0]) : []),
    [node, sortable],
  );
  const state = useMemo<TableState>(
    () => ({
      headers,
      sort: sortable ? sort : null,
      onSort: (column) => setSort((current) => nextSort(current, column)),
    }),
    [headers, sortable, sort],
  );
  const rows = () => (tableRef.current === null ? [] : readRows(tableRef.current));
  const copyTable = () => {
    const current = rows();
    copy(toTsv(current), toHtml(current));
  };
  const downloadCsv = () =>
    saveBlob(new Blob([toCsvFile(rows())], { type: "text/csv;charset=utf-8" }), "table.csv");
  return (
    <div className={styles.wrap}>
      {!live && (
        <div className={styles.toolbar} data-find-ignore>
          {state.sort !== null && (
            <Button
              variant="ghost"
              size="xs"
              icon
              aria-label={t("markdown.table.resetSort")}
              title={t("markdown.table.resetSort")}
              onClick={() => setSort(null)}
            >
              <ListRestart size={13} strokeWidth={1.75} aria-hidden />
            </Button>
          )}
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("markdown.table.copy")}
            title={copied ? t("common.copied") : t("markdown.table.copyHint")}
            onClick={copyTable}
          >
            <CopyIcon copied={copied} size={13} />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("markdown.table.downloadCsv")}
            title={t("markdown.table.downloadCsv")}
            onClick={downloadCsv}
          >
            <Download size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        </div>
      )}
      <div className="md-table">
        <TableContext.Provider value={state}>
          <table ref={tableRef} {...props}>
            {children}
          </table>
        </TableContext.Provider>
      </div>
    </div>
  );
}

/**
 * 表头单元格:能排序时整格可点(点在链接上、或是在选表头文字时不算),文字后面跟排序图标;图标本身是
 * 按钮,键盘也能用。
 */
export function MarkdownTh({ node, children, className, ...props }: WithNode<"th">) {
  const { t } = useTranslation();
  const { headers, sort, onSort } = useContext(TableContext);
  const column = node === undefined ? -1 : headers.indexOf(node);
  if (column < 0)
    return (
      <th className={className} {...props}>
        {children}
      </th>
    );
  const direction = sort?.column === column ? sort.direction : null;
  const Icon = direction === "asc" ? ArrowUp : direction === "desc" ? ArrowDown : ArrowUpDown;
  const label =
    direction === "asc"
      ? t("markdown.table.sortedAsc")
      : direction === "desc"
        ? t("markdown.table.sortedDesc")
        : t("markdown.table.sort");
  // 右对齐的列(数字)图标放在文字前面,表头文字才和下面的数字对齐
  const trailing = props.style?.textAlign !== "right";
  const icon = (
    <button
      type="button"
      className={styles.sortIcon}
      data-sort-icon
      data-leading={!trailing || undefined}
      aria-label={label}
      title={label}
    >
      <Icon size={12} strokeWidth={2} aria-hidden />
    </button>
  );
  const onClick = (event: MouseEvent<HTMLTableCellElement>) => {
    const target = event.target as Element;
    if (target.closest("a") !== null) return;
    if (target.closest("button") === null && (window.getSelection()?.toString() ?? "") !== "")
      return;
    onSort(column);
  };
  return (
    <th
      {...props}
      className={`${className ?? ""} ${styles.sortable}`}
      data-sorted={direction !== null || undefined}
      aria-sort={direction === null ? undefined : direction === "asc" ? "ascending" : "descending"}
      onClick={onClick}
    >
      {!trailing && icon}
      {children}
      {trailing && icon}
    </th>
  );
}

/** 表体:有排序时按所选列重排行(排序用的文本取自解析结果,不读 DOM)。 */
export function MarkdownTbody({ node, children, ...props }: WithNode<"tbody">) {
  const { sort } = useContext(TableContext);
  const rows = useMemo(() => Children.toArray(children).filter(isValidElement), [children]);
  const ordered = useMemo(() => {
    const rowNodes = elementsOf(node, "tr");
    if (sort === null || rowNodes.length !== rows.length) return rows;
    const texts = rowNodes.map((row) => elementsOf(row).map(textOf));
    return sortedRowOrder(texts, sort).map((index) => rows[index]!);
  }, [node, rows, sort]);
  return <tbody {...props}>{ordered}</tbody>;
}
