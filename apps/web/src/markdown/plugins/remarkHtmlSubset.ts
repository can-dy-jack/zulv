/**
 * 原始 HTML 默认整个转义(模型输出不可信),这里只放行一小组白名单标签,而且不透传任何属性:
 *   <details>(可带 open) / <summary> / <kbd> / <mark> / <sub> / <sup> / <br>
 * 在 mdast 上做:`html` 节点里的白名单标签拆出来,开闭标签配对后换成对应元素的节点
 * (`data.hName`);其余标签、带别的属性的标签(<details onclick>)、配不上对的标签(包括流式输出时
 * 还没写完的 <details>)都还原成文字,和以前一样被转义显示。HTML 块里没空行隔开的文字不是 Markdown,
 * 按纯文本显示(和 GitHub 一致);<details> 里空行之后的内容照常按 Markdown 解析。
 */

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: { hName: string; hProperties?: Record<string, boolean> };
}

type Tag = "details" | "summary" | "kbd" | "mark" | "sub" | "sup";

interface TagToken {
  readonly tag: Tag;
  readonly closing: boolean;
  readonly open: boolean;
  readonly raw: string;
}

type Item = { readonly node: MdastNode } | { readonly token: TagToken };

// open 属性只有 <details> 才认;<br> 单独处理成换行节点
const TAG_PATTERN = /<(\/?)(details|summary|kbd|mark|sub|sup)(\s+open)?\s*>|<br\s*\/?>/gi;

// HTML 块里标签之间只有换行缩进的空白文本,放进元素里没有意义
const layoutText = new WeakSet<MdastNode>();

function splitHtml(node: MdastNode): Item[] {
  const value = node.value ?? "";
  const items: Item[] = [];
  let last = 0;
  const pushText = (text: string) => {
    if (text === "") return;
    const textNode: MdastNode = { type: "text", value: text };
    if (/^\s*$/.test(text) && text.includes("\n")) layoutText.add(textNode);
    items.push({ node: textNode });
  };
  for (const match of value.matchAll(TAG_PATTERN)) {
    const raw = match[0];
    const tag = match[2]?.toLowerCase() as Tag | undefined;
    const closing = match[1] === "/";
    const open = match[3] !== undefined;
    if (tag !== undefined && open && (closing || tag !== "details")) continue;
    pushText(value.slice(last, match.index));
    items.push(
      tag === undefined ? { node: { type: "break" } } : { token: { tag, closing, open, raw } },
    );
    last = match.index + raw.length;
  }
  pushText(value.slice(last));
  return items;
}

function wrap(children: MdastNode[]): MdastNode[] {
  const items = children.flatMap<Item>((child) => {
    if (child.type !== "html") return [{ node: child }];
    const parts = splitHtml(child);
    // 没有白名单标签的 html 节点原样保留(照旧被转义成文字)
    return parts.length === 1 && "node" in parts[0]! && parts[0].node.type === "text"
      ? [{ node: child }]
      : parts;
  });
  const tokenAt = (index: number) => {
    const item = items[index]!;
    return "token" in item ? item.token : undefined;
  };
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const token = tokenAt(index);
    if (token === undefined) continue;
    if (!token.closing) {
      stack.push(index);
      continue;
    }
    const position = stack.findLastIndex((openIndex) => tokenAt(openIndex)?.tag === token.tag);
    if (position < 0) continue;
    pairs.set(stack[position]!, index);
    // 它上面没配上的开标签作废(还原成文字)
    stack.length = position;
  }
  const build = (from: number, to: number): MdastNode[] => {
    const out: MdastNode[] = [];
    for (let index = from; index < to; index += 1) {
      const item = items[index]!;
      if ("node" in item) {
        out.push(item.node);
        continue;
      }
      const close = pairs.get(index);
      if (close === undefined) {
        out.push({ type: "text", value: item.token.raw });
        continue;
      }
      const { tag, open } = item.token;
      const inner = build(index + 1, close);
      out.push({
        type: tag,
        data: { hName: tag, ...(open ? { hProperties: { open: true } } : {}) },
        children:
          tag === "details" || tag === "summary" ? inner.filter((n) => !layoutText.has(n)) : inner,
      });
      index = close;
    }
    return out;
  };
  return build(0, items.length);
}

function transform(node: MdastNode): void {
  if (node.children === undefined) return;
  if (node.children.some((child) => child.type === "html")) node.children = wrap(node.children);
  for (const child of node.children) transform(child);
}

/** remark 插件:只改树,不依赖 unified 的类型。 */
export function remarkHtmlSubset() {
  return (tree: MdastNode) => transform(tree);
}
