/**
 * 行内扩展语法的 remark 插件(GFM 之外):
 *   ==高亮==  → <mark>      ++插入++  → <ins>      ^上标^  → <sup>
 * 在 mdast 里做:标记符号可以落在相邻的兄弟节点里,所以 `==**粗体** 文字==` 也能配对;
 * 代码、行内代码、原始 HTML 不是文本节点,天然不受影响。成对规则偏保守,避免误伤:
 * 开标记后面、闭标记前面不能是空白;`==`/`++` 的开标记前、闭标记后不能紧挨 ASCII 字母数字
 * (`C++ 和 C++`、`a==b` 不会被当成标记;中文紧挨着没问题);上标内容不能含空白(`2 ^ 3 ^ 4` 不是上标)。
 * 下标 `~x~` 与 GFM 删除线冲突,不做。
 */

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: { hName: string };
}

interface Syntax {
  readonly type: string;
  readonly tag: string;
  readonly marker: string;
  /** 开标记前、闭标记后不能紧挨 ASCII 字母数字。 */
  readonly wordBoundary: boolean;
  /** 内容里不能有空白(只有上标)。 */
  readonly noSpace: boolean;
}

const SYNTAXES: readonly Syntax[] = [
  { type: "mark", tag: "mark", marker: "=", wordBoundary: true, noSpace: false },
  { type: "ins", tag: "ins", marker: "+", wordBoundary: true, noSpace: false },
  { type: "sup", tag: "sup", marker: "^", wordBoundary: false, noSpace: true },
];

// 标记符号的长度:== 和 ++ 是两个,^ 是一个;更长的连续同符号(=== ++++ ^^)不算标记。
const LENGTH: Record<string, number> = { "=": 2, "+": 2, "^": 1 };

// 标记两侧是兄弟节点(不是文本)时用的占位字符:既不是空白也不是 ASCII 字母数字。
const NODE_EDGE = "\uFFFC";

const isSpace = (char: string) => /\s/.test(char);
const isAsciiAlnum = (char: string) => /[A-Za-z0-9]/.test(char);

interface Marker {
  readonly marker: true;
  readonly canOpen: boolean;
  readonly canClose: boolean;
}
type Item = MdastNode | Marker;
const isMarker = (item: Item): item is Marker => "marker" in item;

function markerPattern(syntax: Syntax): RegExp {
  const char = syntax.marker.replace(/[\\^+=]/g, "\\$&");
  return new RegExp(`(?<!${char})${char}{${LENGTH[syntax.marker]}}(?!${char})`, "g");
}

/** 把文本节点按标记符号拆开,并标出每个标记能不能作开/闭标记。 */
function tokenize(children: MdastNode[], syntax: Syntax): Item[] {
  const pattern = markerPattern(syntax);
  const width = LENGTH[syntax.marker]!;
  const items: Item[] = [];
  children.forEach((child, index) => {
    if (child.type !== "text" || child.value === undefined) {
      items.push(child);
      return;
    }
    const text = child.value;
    let last = 0;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + width;
      // null:紧挨着父节点的边界(前面/后面什么都没有)
      const before = start > 0 ? text[start - 1]! : index > 0 ? NODE_EDGE : null;
      const after = end < text.length ? text[end]! : index < children.length - 1 ? NODE_EDGE : null;
      if (start > last) items.push({ type: "text", value: text.slice(last, start) });
      items.push({
        marker: true,
        canOpen:
          after !== null &&
          !isSpace(after) &&
          !(syntax.wordBoundary && before !== null && isAsciiAlnum(before)),
        canClose:
          before !== null &&
          !isSpace(before) &&
          !(syntax.wordBoundary && after !== null && isAsciiAlnum(after)),
      });
      last = end;
    }
    if (last < text.length) items.push({ type: "text", value: text.slice(last) });
  });
  return items;
}

function hasSpace(items: readonly Item[]): boolean {
  return items.some(
    (item) => !isMarker(item) && item.type === "text" && /\s/.test(item.value ?? ""),
  );
}

function wrap(children: MdastNode[], syntax: Syntax): MdastNode[] {
  const items = tokenize(children, syntax);
  const markerText = syntax.marker.repeat(LENGTH[syntax.marker]!);
  const pairs = new Map<number, number>();
  let open = -1;
  items.forEach((item, index) => {
    if (!isMarker(item)) return;
    const between = items.slice(open + 1, index);
    if (
      open >= 0 &&
      item.canClose &&
      between.length > 0 &&
      !(syntax.noSpace && hasSpace(between))
    ) {
      pairs.set(open, index);
      open = -1;
    } else if (item.canOpen) {
      open = index;
    }
  });
  const build = (from: number, to: number): MdastNode[] => {
    const out: MdastNode[] = [];
    for (let index = from; index < to; index += 1) {
      const item = items[index]!;
      const close = pairs.get(index);
      if (!isMarker(item)) out.push(item);
      else if (close === undefined) out.push({ type: "text", value: markerText });
      else {
        out.push({
          type: syntax.type,
          data: { hName: syntax.tag },
          children: build(index + 1, close),
        });
        index = close;
      }
    }
    return out;
  };
  return mergeText(build(0, items.length));
}

/** 没配上的标记还原成文字后,和相邻文本合并回一个节点。 */
function mergeText(nodes: MdastNode[]): MdastNode[] {
  const merged: MdastNode[] = [];
  for (const node of nodes) {
    const previous = merged[merged.length - 1];
    if (node.type === "text" && previous?.type === "text")
      previous.value = (previous.value ?? "") + (node.value ?? "");
    else merged.push(node.type === "text" ? { ...node } : node);
  }
  return merged;
}

function transform(node: MdastNode): void {
  if (node.children === undefined) return;
  // 代码类节点没有 children;html 是 value 节点,同样不进来
  for (const syntax of SYNTAXES)
    if (
      node.children.some((child) => child.type === "text" && child.value?.includes(syntax.marker))
    )
      node.children = wrap(node.children, syntax);
  for (const child of node.children) transform(child);
}

/** remark 插件:只改树,不依赖 unified 的类型。 */
export function remarkInlineExtras() {
  return (tree: MdastNode) => transform(tree);
}
