import { isScratchProject, type DirectoryEntry, type Project } from "@zulv/contracts";

/** 路径用哪种分隔符:含反斜杠又没有正斜杠的当作 Windows 路径。 */
export const separatorOf = (path: string): "/" | "\\" =>
  path.includes("\\") && !path.includes("/") ? "\\" : "/";

/** 保证以分隔符结尾(根目录本身已经以分隔符结尾)。 */
export const asDirectory = (path: string, separator: string): string =>
  path.endsWith("/") || path.endsWith(separator) ? path : `${path}${separator}`;

/**
 * 路径栏的文本拆成"当前目录"和"过滤词":最后一个分隔符之前(含它)是目录,之后是过滤词。
 * 还没有分隔符(例如刚输入 `~`)时目录未定,返回 null。
 */
export function splitPathInput(text: string): { dir: string | null; filter: string } {
  const index = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
  return index < 0
    ? { dir: null, filter: text }
    : { dir: text.slice(0, index + 1), filter: text.slice(index + 1) };
}

/** 按过滤词筛选子目录:前缀匹配在前,其余包含匹配在后;隐藏目录只有过滤词以 `.` 开头时才显示。 */
export function filterEntries(
  entries: ReadonlyArray<DirectoryEntry>,
  filter: string,
): DirectoryEntry[] {
  const needle = filter.toLowerCase();
  const visible = needle.startsWith(".") ? entries : entries.filter((e) => !e.name.startsWith("."));
  if (needle === "") return [...visible];
  const prefix: DirectoryEntry[] = [];
  const infix: DirectoryEntry[] = [];
  for (const entry of visible) {
    const name = entry.name.toLowerCase();
    if (name.startsWith(needle)) prefix.push(entry);
    else if (name.includes(needle)) infix.push(entry);
  }
  return [...prefix, ...infix];
}

/** 打开对话框时路径栏的初始内容:最近添加的项目的父目录;还没有项目就是主目录(服务端展开 `~`)。 */
export function initialDirectory(projects: ReadonlyArray<Project>): string {
  const last = projects.findLast((project) => !isScratchProject(project));
  if (last === undefined) return "~/";
  const separator = separatorOf(last.rootPath);
  const trimmed = last.rootPath.replace(/[\\/]+$/, "");
  const index = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (index < 0) return "~/";
  return trimmed.slice(0, index + 1) || separator;
}
