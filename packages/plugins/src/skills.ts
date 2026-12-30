import { parse as parseYaml } from "yaml";
import { isRecord } from "./spec.ts";

/** 一个技能的元数据(Agent Skills 规范的 frontmatter);正文不留。 */
export interface SkillInfo {
  readonly name: string;
  readonly description: string;
}

export type SkillResult =
  | { readonly ok: true; readonly skill: SkillInfo }
  | { readonly ok: false; readonly error: string };

/** 技能名:1–64 个小写字母、数字和 `-`,首尾不是 `-`,不能有 `--`。 */
export const isValidSkillName = (name: string): boolean =>
  name.length >= 1 &&
  name.length <= 64 &&
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(name) &&
  !name.includes("--");

/** 取出开头 `---` 之间的 frontmatter;没有是 null。 */
function frontmatterOf(text: string): string | null {
  const body = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(body);
  return match?.[1] ?? null;
}

/**
 * 校验一个 `SKILL.md`(https://agentskills.io/specification):要有 frontmatter,`name` 合规且等于目录名,
 * `description` 1–1024 字符,`compatibility` 写了就 1–500 字符,`metadata` 写了就是字符串到字符串。
 */
export function parseSkillFile(text: string, directoryName: string): SkillResult {
  const frontmatter = frontmatterOf(text);
  if (frontmatter === null) return { ok: false, error: "SKILL.md has no YAML frontmatter." };
  let data: unknown;
  try {
    data = parseYaml(frontmatter);
  } catch (error) {
    return {
      ok: false,
      error: `SKILL.md frontmatter is not valid YAML: ${(error as Error).message}`,
    };
  }
  if (!isRecord(data)) return { ok: false, error: "SKILL.md frontmatter must be a mapping." };
  const { name, description, compatibility, metadata } = data;
  if (typeof name !== "string" || !isValidSkillName(name))
    return { ok: false, error: "Skill name must be 1-64 lowercase letters, digits or hyphens." };
  if (name !== directoryName)
    return {
      ok: false,
      error: `Skill name "${name}" does not match its directory "${directoryName}".`,
    };
  if (typeof description !== "string" || description.trim() === "" || description.length > 1024)
    return { ok: false, error: "Skill description must be 1-1024 characters." };
  if (
    compatibility !== undefined &&
    (typeof compatibility !== "string" || compatibility.length < 1 || compatibility.length > 500)
  )
    return { ok: false, error: "Skill compatibility must be 1-500 characters." };
  if (
    metadata !== undefined &&
    (!isRecord(metadata) || Object.values(metadata).some((value) => typeof value !== "string"))
  )
    return { ok: false, error: "Skill metadata must map strings to strings." };
  return { ok: true, skill: { name, description: description.trim() } };
}
