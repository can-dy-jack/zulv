import * as Schema from "effect/Schema";
import {
  decodeArgs,
  ToolContent,
  ToolError,
  type McpPrincipal,
  type Tool,
} from "../api/mcpTool.ts";

// 阶段 2a:没有原生技能加载方式(或还没接上)的 agent,经 zulv 自己的 MCP 用技能。
// 技能名和说明写在工具描述里,模型按描述判断要不要用;调用时返回 SKILL.md 和技能目录的绝对路径,
// 技能里提到的脚本、参考资料由 agent 自己用读文件 / shell 去读。

/** 一个能用的技能。`id` 是 `<插件>:<技能>`,同名技能靠它区分。 */
export interface SkillEntry {
  readonly id: string;
  readonly plugin: string;
  readonly name: string;
  readonly description: string;
  /** 技能目录的绝对路径(插件的只读副本里)。 */
  readonly dir: string;
}

export interface SkillToolDeps {
  /** 这个项目里开着的插件带的技能(核对过副本);`threadId` 的 agent 自己加载技能时是空的。 */
  list(projectId: string, threadId?: string): ReadonlyArray<SkillEntry>;
  /** 读 SKILL.md 全文;读不了是 null。 */
  read(entry: SkillEntry): string | null;
}

/** 工具描述里最多列多少个技能、每个说明多长:描述每个回合都会进上下文。 */
const MAX_LISTED = 100;
const MAX_DESCRIPTION = 300;
/** 返回的 SKILL.md 最长多少(规范建议正文不超过 500 行)。 */
const MAX_BODY = 256 * 1024;

const SkillArgs = Schema.Struct({ name: Schema.String });

/** 工具描述:说明怎么用,再列出技能(说明太长截断)。导出给测试。 */
export function skillToolDescription(skills: ReadonlyArray<SkillEntry>): string {
  const counts = new Map<string, number>();
  for (const skill of skills) counts.set(skill.name, (counts.get(skill.name) ?? 0) + 1);
  const listed = skills.slice(0, MAX_LISTED).map((skill) => {
    const name = counts.get(skill.name) === 1 ? skill.name : skill.id;
    const description =
      skill.description.length > MAX_DESCRIPTION
        ? `${skill.description.slice(0, MAX_DESCRIPTION)}…`
        : skill.description;
    return `- ${name}: ${description}`;
  });
  const more =
    skills.length > MAX_LISTED
      ? [`(and ${skills.length - MAX_LISTED} more; call with a name to load it)`]
      : [];
  return [
    "Load a skill: a set of instructions (and possibly scripts or reference files) for a specific kind of task.",
    "When the user's request matches a skill's description, call this tool with the skill's name before doing the task, then follow the instructions it returns.",
    "Relative paths in a skill are relative to the skill's base directory, which the result gives.",
    "",
    "Available skills:",
    ...listed,
    ...more,
  ].join("\n");
}

/** 按名字找技能:`<插件>:<技能>` 精确匹配,只写技能名时要唯一。 */
export function findSkill(
  skills: ReadonlyArray<SkillEntry>,
  name: string,
): SkillEntry | "ambiguous" | null {
  const wanted = name.trim().replace(/^\//, "");
  const exact = skills.find((skill) => skill.id === wanted);
  if (exact !== undefined) return exact;
  const byName = skills.filter((skill) => skill.name === wanted);
  return byName.length === 1 ? byName[0]! : byName.length > 1 ? "ambiguous" : null;
}

export function skillTools(deps: SkillToolDeps): Tool[] {
  const listFor = (principal: McpPrincipal) =>
    principal.projectId === undefined ? [] : deps.list(principal.projectId, principal.threadId);
  return [
    {
      name: "skill",
      description: (principal) => skillToolDescription(listFor(principal)),
      scope: "read",
      // 只给 agent 令牌,且这个项目里真有技能时才出现
      visible: (principal) => principal.threadId !== undefined && listFor(principal).length > 0,
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description: "The skill's name, as listed in this tool's description.",
          },
        },
        required: ["name"],
        additionalProperties: false,
      },
      run: (args, principal) => {
        const { name } = decodeArgs(SkillArgs, args);
        const skills = listFor(principal);
        const skill = findSkill(skills, name);
        if (skill === "ambiguous")
          throw new ToolError(
            `Several plugins have a skill named "${name}"; use one of: ${skills
              .filter((item) => item.name === name.trim())
              .map((item) => item.id)
              .join(", ")}.`,
          );
        if (skill === null) throw new ToolError(`Unknown skill: ${name}`);
        const body = deps.read(skill);
        if (body === null) throw new ToolError(`The skill ${skill.id} cannot be read.`);
        const clipped = body.length > MAX_BODY ? `${body.slice(0, MAX_BODY)}\n…(truncated)` : body;
        return new ToolContent([
          {
            type: "text",
            text: `Skill: ${skill.id}\nBase directory for this skill: ${skill.dir}\n\n${clipped}`,
          },
        ]);
      },
    },
  ];
}
