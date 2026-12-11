import type { WorkspaceEntry } from "@zulv/contracts";

/** `@` 列表的一项:工作目录里的文件或文件夹(路径相对线程的工作目录)。 */
export interface MentionItem {
  readonly id: string;
  readonly kind: "file" | "directory";
  readonly path: string;
  /** 文件名(行首显示)。 */
  readonly name: string;
  /** 所在目录(说明);最上层是空串。 */
  readonly parent: string;
}

export function mentionItems(entries: ReadonlyArray<WorkspaceEntry>): MentionItem[] {
  return entries.map((entry) => {
    const slash = entry.path.lastIndexOf("/");
    return {
      id: `${entry.kind}:${entry.path}`,
      kind: entry.kind,
      path: entry.path,
      name: entry.path.slice(slash + 1),
      parent: slash === -1 ? "" : entry.path.slice(0, slash),
    };
  });
}

/**
 * 选中后插进草稿的文字:`@相对路径 `,文件夹带结尾的 `/`;路径里有空白时加引号(`@"a b.txt" `),
 * 免得被当成两个词。agent 收到的就是这段文字。
 */
export function mentionText(item: Pick<MentionItem, "kind" | "path">): string {
  const path = item.kind === "directory" ? `${item.path}/` : item.path;
  return /\s/.test(path) ? `@"${path.replaceAll('"', '\\"')}" ` : `@${path} `;
}

/** 文件扩展名(不含点,小写);没有是 null。给文件图标认语言用。 */
export function fileExtension(name: string): string | null {
  const dot = name.lastIndexOf(".");
  return dot <= 0 || dot === name.length - 1 ? null : name.slice(dot + 1).toLowerCase();
}
