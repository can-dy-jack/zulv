/**
 * Kiro Spec tasks.md 解析器。
 *
 * tasks.md 是 Kiro 规格驱动开发里的任务清单文件,格式是带 checkbox 的 Markdown 列表:
 *
 * ```markdown
 * # Implementation Plan
 *
 * - [ ] 1. Create AuthService class
 *   - [ ] 1.1 Implement login method
 *   - [x] 1.2 Implement password reset method
 * - [ ] 2. Create EmailService class
 * ```
 *
 * - `- [ ]` 待办,`- [x]` 完成,`- [~]` / `[-]` 进行中
 * - 缩进决定层级(每级 2 个空格),最多两层
 * - 任务编号(如 `1.` `1.1.`)是任务文本的一部分,原样保留
 * - 不匹配 checkbox 格式的行(标题、说明文字)忽略
 */

export type SpecTaskStatus = "pending" | "in_progress" | "completed";

export interface SpecTask {
  /** 任务原文(含编号前缀,如 `1.1 Implement login method`)。 */
  readonly text: string;
  readonly status: SpecTaskStatus;
  /** 层级:0 是顶层任务,1 是子任务。 */
  readonly depth: number;
  /** 在文件里的行号(0 起)。 */
  readonly line: number;
}

export interface SpecTasksReport {
  readonly tasks: ReadonlyArray<SpecTask>;
  readonly total: number;
  readonly completed: number;
  readonly inProgress: number;
}

const TASK_LINE_PATTERN = /^(\s*)- \[([ xX~\-])\]\s*(.+?)\s*$/;

function statusOf(marker: string): SpecTaskStatus {
  if (marker === "x" || marker === "X") return "completed";
  if (marker === "~" || marker === "-") return "in_progress";
  return "pending";
}

/** 解析 tasks.md 的全文内容。不符合格式的行跳过,不会抛错。 */
export function parseSpecTasks(content: string): SpecTasksReport {
  const tasks: SpecTask[] = [];
  const lines = content.split("\n");
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber += 1) {
    const match = TASK_LINE_PATTERN.exec(lines[lineNumber] ?? "");
    if (match === null) continue;
    const indent = match[1] ?? "";
    const marker = match[2] ?? " ";
    const text = match[3] ?? "";
    if (text === "") continue;
    // 每 2 个空格是一级;tab 当作 2 个空格
    const depth = Math.min(1, Math.floor(indent.replaceAll("\t", "  ").length / 2));
    tasks.push({
      text,
      status: statusOf(marker),
      depth,
      line: lineNumber,
    });
  }
  const completed = tasks.filter((task) => task.status === "completed").length;
  const inProgress = tasks.filter((task) => task.status === "in_progress").length;
  return {
    tasks,
    total: tasks.length,
    completed,
    inProgress,
  };
}

/**
 * 判断一个路径(相对工作目录,用 `/` 分隔)是不是 Kiro spec 的 tasks.md。
 * 匹配 `.kiro/specs/<spec-name>/tasks.md` 形状。
 * 这里重复一份路径判断是为了让 shared 包不依赖服务端代码。
 */
export function isSpecTasksPath(path: string): boolean {
  const parts = path.split("/");
  return (
    parts.length === 4 &&
    parts[0] === ".kiro" &&
    parts[1] === "specs" &&
    parts[2] !== "" &&
    parts[3] === "tasks.md"
  );
}

/**
 * 判断一个路径是不是 Kiro spec 目录下的文件(任意文件名)。
 * 匹配 `.kiro/specs/<spec-name>/<file>` 形状。
 */
export function isKiroSpecPath(path: string): boolean {
  const parts = path.split("/");
  return (
    parts.length === 4 &&
    parts[0] === ".kiro" &&
    parts[1] === "specs" &&
    parts[2] !== "" &&
    parts[3] !== ""
  );
}

/** 从 spec 文件路径里取 spec 名称(`.kiro/specs/my-spec/tasks.md` → `my-spec`)。不是 spec 路径返回 null。 */
export function specNameOfPath(path: string): string | null {
  if (!isKiroSpecPath(path)) return null;
  return path.split("/")[2] ?? null;
}
