/**
 * GitHub 风格的提示块:引用块的第一行单独写 `[!NOTE]`(也支持 TIP / IMPORTANT / WARNING / CAUTION,
 * 不分大小写),引用块就变成提示块。这里只在 mdast 上做两件事:去掉标记行,给引用块打上
 * `data-callout="note"`;标题(随语言变)、图标和样式由 Markdown.tsx 的 blockquote 组件负责。
 * 不认的类型、标记后面还跟着别的字、标记不在第一行,都保持普通引用块。
 */

interface MdastNode {
  type: string;
  value?: string;
  children?: MdastNode[];
  data?: { hProperties: Record<string, string> };
}

export const CALLOUT_TYPES = ["note", "tip", "important", "warning", "caution"] as const;
export type CalloutType = (typeof CALLOUT_TYPES)[number];

export const isCalloutType = (value: unknown): value is CalloutType =>
  typeof value === "string" && (CALLOUT_TYPES as readonly string[]).includes(value);

const MARKER = new RegExp(`^\\[!(${CALLOUT_TYPES.join("|")})\\][ \\t]*(?:\\r?\\n|$)`, "i");

function transform(node: MdastNode): void {
  if (node.children === undefined) return;
  if (node.type === "blockquote") {
    const paragraph = node.children[0];
    const text = paragraph?.type === "paragraph" ? paragraph.children?.[0] : undefined;
    const match = text?.type === "text" ? MARKER.exec(text.value ?? "") : null;
    if (paragraph !== undefined && text !== undefined && match !== null) {
      text.value = (text.value ?? "").slice(match[0].length);
      if (text.value === "") paragraph.children?.shift();
      if (paragraph.children?.length === 0) node.children.shift();
      node.data = { hProperties: { dataCallout: match[1]!.toLowerCase() } };
    }
  }
  for (const child of node.children) transform(child);
}

/** remark 插件:只改树,不依赖 unified 的类型。 */
export function remarkCallouts() {
  return (tree: MdastNode) => transform(tree);
}
