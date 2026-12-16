import type { GitChangeKind, GitFileStatus } from "@zulv/contracts";

export type GitSection = "conflicted" | "staged" | "unstaged";

/** 面板里的一行:同一个文件又暂存又改过,会在"已暂存"和"更改"里各出现一次。 */
export interface GitRow {
  readonly key: string;
  readonly section: GitSection;
  readonly path: string;
  readonly origPath: string | undefined;
  readonly kind: GitChangeKind;
  /** 看 diff 时的取法:已暂存 / 未暂存 / 未跟踪。 */
  readonly diff: "staged" | "unstaged" | "untracked";
}

export interface GitRows {
  readonly conflicted: ReadonlyArray<GitRow>;
  readonly staged: ReadonlyArray<GitRow>;
  readonly unstaged: ReadonlyArray<GitRow>;
}

export function groupFiles(files: ReadonlyArray<GitFileStatus>): GitRows {
  const conflicted: GitRow[] = [];
  const staged: GitRow[] = [];
  const unstaged: GitRow[] = [];
  for (const file of files) {
    if (file.unstaged === "conflicted") {
      conflicted.push({
        key: `conflicted:${file.path}`,
        section: "conflicted",
        path: file.path,
        origPath: undefined,
        kind: "conflicted",
        diff: "unstaged",
      });
      continue;
    }
    if (file.staged !== null)
      staged.push({
        key: `staged:${file.path}`,
        section: "staged",
        path: file.path,
        origPath: file.origPath,
        kind: file.staged,
        diff: "staged",
      });
    if (file.unstaged !== null)
      unstaged.push({
        key: `unstaged:${file.path}`,
        section: "unstaged",
        path: file.path,
        origPath: undefined,
        kind: file.unstaged,
        diff: file.unstaged === "untracked" ? "untracked" : "unstaged",
      });
  }
  return { conflicted, staged, unstaged };
}

const LETTERS: Record<GitChangeKind, string> = {
  modified: "M",
  added: "A",
  deleted: "D",
  renamed: "R",
  copied: "C",
  typechange: "T",
  untracked: "U",
  conflicted: "!",
};

export const statusLetter = (kind: GitChangeKind): string => LETTERS[kind];

/** 路径拆成目录(含结尾的 `/`)和文件名;目录条目(`dir/`)的文件名保留结尾的 `/`。 */
export function splitPath(path: string): { readonly dir: string; readonly name: string } {
  const trimmed = path.endsWith("/") ? path.slice(0, -1) : path;
  const slash = trimmed.lastIndexOf("/");
  if (slash === -1) return { dir: "", name: path };
  return { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

/** 提交按钮的状态:有暂存就提交暂存的;没有暂存但有改动就"全部提交";都没有不能提交。 */
export function commitMode(rows: GitRows): "staged" | "all" | "none" {
  if (rows.staged.length > 0) return "staged";
  return rows.unstaged.length > 0 ? "all" : "none";
}
