import type { Project } from "@zulv/contracts";

/**
 * 复用主题分类色板前 8 档作为项目徽章色相(chart-9/10 在部分主题里是中性灰),
 * 换主题时自动跟随深浅色与整体配色协调。
 */
export const MONOGRAM_TONES = [
  "--chart-1",
  "--chart-2",
  "--chart-3",
  "--chart-4",
  "--chart-5",
  "--chart-6",
  "--chart-7",
  "--chart-8",
] as const;

export type MonogramTone = (typeof MONOGRAM_TONES)[number];

const ALNUM = /\p{L}|\p{N}/u;

/**
 * 从项目名提取单个展示字符:
 * - `@scope/name` 优先取包名部分;
 * - 跳过前导符号(`.dotfiles` -> `D`、`_tmp` -> `T`);
 * - 英文字母转大写,中日韩等文字保持原样;纯符号/表情取首个字符,空串兜底 `?`。
 */
export function projectMonogramChar(name: string): string {
  const trimmed = name.trim();
  if (trimmed === "") return "?";

  let source = trimmed;
  if (source.startsWith("@")) {
    const slash = source.indexOf("/");
    if (slash !== -1 && slash < source.length - 1) {
      source = source.slice(slash + 1);
    }
  }

  const match = ALNUM.exec(source) ?? ALNUM.exec(trimmed);
  if (match !== null) {
    return match[0].toUpperCase();
  }

  const first = trimmed.codePointAt(0);
  return first === undefined ? "?" : String.fromCodePoint(first);
}

/** 确定性 FNV-1a 32-bit 哈希,将任意字符串均匀映射到 `[0, count)`。 */
export function projectToneIndex(seed: string, count: number = MONOGRAM_TONES.length): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % count;
}

export interface ProjectMonogram {
  readonly char: string;
  readonly toneVar: MonogramTone;
}

/** 根据项目信息生成稳定的单字徽章字符与主题色变量名。 */
export function projectMonogram(
  project: Pick<Project, "id" | "name" | "rootPath">,
): ProjectMonogram {
  const seed = project.rootPath || project.id || project.name;
  return {
    char: projectMonogramChar(project.name),
    toneVar: MONOGRAM_TONES[projectToneIndex(seed)]!,
  };
}
