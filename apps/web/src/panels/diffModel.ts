/** diff 面板和源代码管理共用的纯逻辑:解析补丁、并排视图的行配对、按行高亮、文件树、评审评论。 */

export type LineKind = "add" | "del" | "ctx" | "hunk" | "meta";

export interface DiffLine {
  readonly kind: LineKind;
  readonly text: string;
  readonly oldNo: number | null;
  readonly newNo: number | null;
  /** hunk 行是这个文件的第几个 hunk(从 0 起);其他行为 null。 */
  readonly hunk: number | null;
}

export type FileStatus = "modified" | "added" | "deleted" | "renamed";

export interface FileDiff {
  readonly path: string;
  /** 重命名前的路径;不是重命名为 null。 */
  readonly oldPath: string | null;
  readonly status: FileStatus;
  readonly binary: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly lines: ReadonlyArray<DiffLine>;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
/** 文件头里界面不显示的行(路径和状态已经在文件头那一行体现)。 */
const HIDDEN_HEADERS =
  /^(diff --git |index |--- |\+\+\+ |similarity index |rename (from|to) |dissimilarity index )/;

/** 把 unified diff 按文件拆开,给每行算出新旧行号,并认出新增、删除、重命名、二进制。 */
export function parsePatch(patch: string): FileDiff[] {
  interface Draft {
    path: string;
    oldPath: string | null;
    status: FileStatus;
    binary: boolean;
    additions: number;
    deletions: number;
    lines: DiffLine[];
  }
  const files: Draft[] = [];
  let current: Draft | null = null;
  let oldNo = 0;
  let newNo = 0;
  let hunks = 0;
  const start = (path: string): Draft => {
    const draft: Draft = {
      path,
      oldPath: null,
      status: "modified",
      binary: false,
      additions: 0,
      deletions: 0,
      lines: [],
    };
    files.push(draft);
    hunks = 0;
    return draft;
  };
  const line = (
    kind: LineKind,
    text: string,
    o: number | null,
    n: number | null,
    hunk: number | null = null,
  ) => current!.lines.push({ kind, text, oldNo: o, newNo: n, hunk });
  for (const raw of patch.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      current = start(
        /^diff --git a\/.* b\/(.*)$/.exec(raw)?.[1] ?? raw.slice("diff --git ".length),
      );
      continue;
    }
    if (current === null) {
      if (raw === "") continue;
      current = start("");
    }
    if (raw.startsWith("rename from ")) {
      current.oldPath = raw.slice("rename from ".length);
      current.status = "renamed";
    } else if (raw.startsWith("rename to ")) current.path = raw.slice("rename to ".length);
    else if (raw.startsWith("new file mode")) current.status = "added";
    else if (raw.startsWith("deleted file mode")) current.status = "deleted";
    // 文件头只在第一个 hunk 之前;之后以 `--- ` 开头的是真正的删除行(比如删掉一行 SQL 注释)
    if (hunks === 0 && HIDDEN_HEADERS.test(raw)) continue;
    const hunk = HUNK.exec(raw);
    if (hunk !== null) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      line("hunk", raw, null, null, hunks++);
    } else if (raw.startsWith("+")) {
      current.additions += 1;
      line("add", raw.slice(1), null, newNo++);
    } else if (raw.startsWith("-")) {
      current.deletions += 1;
      line("del", raw.slice(1), oldNo++, null);
    } else if (
      raw.startsWith("\\") ||
      /^(new|deleted) file mode|^(rename|similarity|Binary|GIT binary)/.test(raw)
    ) {
      if (/^(Binary|GIT binary)/.test(raw)) current.binary = true;
      line("meta", raw, null, null);
    } else if (raw.startsWith(" ")) {
      line("ctx", raw.slice(1), oldNo++, newNo++);
    }
  }
  return files;
}

/** 并排视图的一行:左右各一格(增删配对,没配上的一边是 null),或者横跨两边的行(hunk 头、说明)。 */
export type SplitRow =
  | { readonly kind: "pair"; readonly left: DiffLine | null; readonly right: DiffLine | null }
  | { readonly kind: "full"; readonly line: DiffLine };

/** 连续的删除行和紧跟着的新增行一对一并排;多出来的一边留空。上下文行两边都放。 */
export function toSplitRows(lines: ReadonlyArray<DiffLine>): SplitRow[] {
  const rows: SplitRow[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (line.kind === "hunk" || line.kind === "meta") {
      rows.push({ kind: "full", line });
      index += 1;
    } else if (line.kind === "ctx") {
      rows.push({ kind: "pair", left: line, right: line });
      index += 1;
    } else {
      const removed: DiffLine[] = [];
      const added: DiffLine[] = [];
      while (lines[index]?.kind === "del") removed.push(lines[index++]!);
      while (lines[index]?.kind === "add") added.push(lines[index++]!);
      for (let i = 0; i < Math.max(removed.length, added.length); i += 1)
        rows.push({ kind: "pair", left: removed[i] ?? null, right: added[i] ?? null });
    }
  }
  return rows;
}

/**
 * highlight.js 的输出按换行拆成一行一份、每份自己标签配平:跨行的 token(多行注释、模板字符串)
 * 在行尾关掉、下一行开头重新打开,这样每行的 HTML 都能单独放进一个元素。
 */
export function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let current = "";
  for (const part of html.split(/(<span[^>]*>|<\/span>)/)) {
    if (part.startsWith("<span")) {
      open.push(part);
      current += part;
    } else if (part === "</span>") {
      open.pop();
      current += part;
    } else {
      const pieces = part.split("\n");
      pieces.forEach((piece, i) => {
        if (i > 0) {
          lines.push(current + "</span>".repeat(open.length));
          current = open.join("");
        }
        current += piece;
      });
    }
  }
  lines.push(current + "</span>".repeat(open.length));
  return lines;
}

/**
 * 给一个文件的 diff 行算语法高亮:每个 hunk 把"旧侧"(上下文 + 删除)和"新侧"(上下文 + 新增)
 * 各当成一段代码高亮(`highlight` 由调用方给,认不出语言返回 null),再按行分回去。
 * 返回和 `lines` 一一对应的 HTML(hunk、说明行和没高亮的行是 null)。
 */
export function highlightDiffLines(
  lines: ReadonlyArray<DiffLine>,
  highlight: (text: string) => string | null,
): Array<string | null> {
  const result: Array<string | null> = lines.map(() => null);
  let from = 0;
  const flush = (to: number) => {
    const oldSide: number[] = [];
    const newSide: number[] = [];
    for (let i = from; i < to; i += 1) {
      const kind = lines[i]!.kind;
      if (kind === "ctx" || kind === "del") oldSide.push(i);
      if (kind === "ctx" || kind === "add") newSide.push(i);
    }
    for (const side of [oldSide, newSide]) {
      if (side.length === 0) continue;
      const html = highlight(side.map((i) => lines[i]!.text).join("\n"));
      if (html === null) continue;
      const parts = splitHighlightedLines(html);
      if (parts.length !== side.length) continue;
      side.forEach((lineIndex, i) => {
        const kind = lines[lineIndex]!.kind;
        // 上下文行两侧都有,用新侧的
        if (kind !== "ctx" || side === newSide) result[lineIndex] = parts[i]!;
      });
    }
  };
  lines.forEach((line, i) => {
    if (line.kind === "hunk") {
      flush(i);
      from = i + 1;
    }
  });
  flush(lines.length);
  return result;
}

// ---- 文件树 ----

export interface TreeRow {
  readonly key: string;
  readonly depth: number;
  /** 显示名(单子目录链压成 `a/b/c`)。 */
  readonly name: string;
  /** 文件在 `files` 里的下标;目录为 null。 */
  readonly file: number | null;
}

interface TreeNode {
  name: string;
  children: Map<string, TreeNode>;
  file: number | null;
}

/** 文件路径列表 → 缩进的树(目录在前、同类按名字排;只有一个子目录的目录链压成一行)。 */
export function buildTreeRows(paths: ReadonlyArray<string>): TreeRow[] {
  const root: TreeNode = { name: "", children: new Map(), file: null };
  paths.forEach((path, fileIndex) => {
    let node = root;
    const parts = path.split("/").filter((part) => part !== "");
    parts.forEach((part, i) => {
      let child = node.children.get(part);
      if (child === undefined) {
        child = { name: part, children: new Map(), file: null };
        node.children.set(part, child);
      }
      if (i === parts.length - 1) child.file = fileIndex;
      node = child;
    });
  });
  const rows: TreeRow[] = [];
  const walk = (node: TreeNode, depth: number, prefix: string) => {
    const sorted = [...node.children.values()].sort(
      (a, b) => Number(b.file === null) - Number(a.file === null) || a.name.localeCompare(b.name),
    );
    for (const child of sorted) {
      let name = child.name;
      let tail = child;
      // 只压目录链:只剩一个子项而且它还是目录
      while (tail.file === null && tail.children.size === 1) {
        const only = [...tail.children.values()][0]!;
        if (only.file !== null) break;
        tail = only;
        name += `/${tail.name}`;
      }
      const key = `${prefix}/${name}`;
      rows.push({ key, depth, name, file: tail.file });
      if (tail.file === null) walk(tail, depth + 1, key);
    }
  };
  walk(root, 0, "");
  return rows;
}

// ---- 评审评论 ----

export interface ReviewComment {
  readonly id: string;
  readonly path: string;
  /** 评论的是删除的行(旧文件的行号)还是新增/上下文的行(新文件的行号)。 */
  readonly side: "old" | "new";
  readonly line: number;
  readonly text: string;
  /** 被评论那一行的内容,发给 agent 时带上,免得行号对不上。 */
  readonly snippet: string;
}

/** 评论所在的行:删除行评旧侧,其他行评新侧;hunk 头和说明行不能评论(null)。 */
export function commentTarget(line: DiffLine): { side: "old" | "new"; line: number } | null {
  if (line.kind === "del" && line.oldNo !== null) return { side: "old", line: line.oldNo };
  if ((line.kind === "add" || line.kind === "ctx") && line.newNo !== null)
    return { side: "new", line: line.newNo };
  return null;
}

/** 把评论整理成一段发给 agent 的文字:按文件分组,每条带行号和那一行的内容。 */
export function formatReview(comments: ReadonlyArray<ReviewComment>, source: string): string {
  const byPath = new Map<string, ReviewComment[]>();
  for (const comment of comments)
    byPath.set(comment.path, [...(byPath.get(comment.path) ?? []), comment]);
  const sections = [...byPath.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([path, list]) => {
      const items = list
        .toSorted((a, b) => a.line - b.line)
        .map((comment) => {
          const where =
            comment.side === "old" ? `line ${comment.line} (removed)` : `line ${comment.line}`;
          const snippet =
            comment.snippet.trim() === ""
              ? ""
              : `\n  \`${comment.snippet.trim().replaceAll("`", "'")}\``;
          return `- ${where}: ${comment.text.trim().replace(/\n/g, "\n  ")}${snippet}`;
        });
      return `${path}\n${items.join("\n")}`;
    });
  return `Review comments on ${source}:\n\n${sections.join("\n\n")}`;
}
