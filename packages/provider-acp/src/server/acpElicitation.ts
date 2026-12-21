// ACP 的表单请求(`elicitation/create`,mode "form"):agent 用 JSON Schema 描述要用户填的字段,
// 这里把它翻成界面认的问题列表,再把用户的回答翻回 `accept` 的 content。
// Claude 的 AskUserQuestion 就走这条:每题一个字段 `question_<n>`(单选 oneOf、多选 array + anyOf),
// 再配一个可选的自由文本字段 `question_<n>_custom`("其他");omp 的 ask 是 `q<n>` 配 `q<n>__other`。

import { QUESTION_SKIP_OPTION, QUESTION_SUBMIT_OPTION } from "@zulv/contracts";
import type { AnswerInfo, QuestionInfo } from "@zulv/provider-core/server/adapter";

export interface ElicitationFormParams {
  readonly mode?: string;
  readonly message?: string;
  readonly requestedSchema?: {
    readonly properties?: Readonly<Record<string, unknown>>;
    readonly required?: ReadonlyArray<string>;
  };
  /** codex-acp 的异步提问带 `codex.delivery: "async"`(不挡回合,回合结束后还能回答)。 */
  readonly _meta?: unknown;
}

interface ChoiceOption {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

type Primitive = "string" | "number" | "boolean";

interface Field {
  readonly question: QuestionInfo;
  /** `text` 题、单选里的布尔 / 数字要还原成 schema 声明的类型。 */
  readonly primitive: Primitive;
  readonly customKey: string | null;
}

export interface ParsedElicitation {
  readonly title: string;
  readonly questions: ReadonlyArray<QuestionInfo>;
  /** 把用户的决定翻成 ACP 的 `CreateElicitationResponse`。 */
  result(optionId: string, answers: ReadonlyArray<AnswerInfo> | undefined): unknown;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value : undefined;

function titledOptions(list: unknown): ChoiceOption[] | null {
  if (!Array.isArray(list)) return null;
  const options: ChoiceOption[] = [];
  for (const entry of list) {
    const item = record(entry);
    const constant = item?.const;
    if (item === null || !["string", "number", "boolean"].includes(typeof constant)) continue;
    const value = String(constant);
    const description = str(item.description);
    options.push({
      value,
      label: str(item.title) ?? value,
      ...(description === undefined ? {} : { description }),
    });
  }
  return options;
}

function enumOptions(field: Record<string, unknown>): ChoiceOption[] | null {
  if (!Array.isArray(field.enum)) return null;
  const names = Array.isArray(field.enumNames) ? field.enumNames : [];
  return field.enum.map((value, index) => ({
    value: String(value as string),
    label:
      typeof names[index] === "string" && names[index] !== ""
        ? names[index]
        : String(value as string),
  }));
}

/** 字段的可选项;不是选择题返回 null。 */
function optionsOf(field: Record<string, unknown>): ChoiceOption[] | null {
  const own = titledOptions(field.oneOf) ?? titledOptions(field.anyOf) ?? enumOptions(field);
  if (own !== null) return own;
  const items = record(field.items);
  if (items === null) return null;
  return titledOptions(items.anyOf) ?? titledOptions(items.oneOf) ?? enumOptions(items);
}

const OTHER_SUFFIXES = ["_custom", "__other"] as const;

const YES_NO: ChoiceOption[] = [
  { value: "true", label: "Yes" },
  { value: "false", label: "No" },
];

/** 解析表单请求;不是能画成问题的表单(没有字段、字段全认不出)也返回结果,问题列表为空。 */
export function parseFormElicitation(params: ElicitationFormParams): ParsedElicitation {
  const properties = params.requestedSchema?.properties ?? {};
  const required = new Set(params.requestedSchema?.required ?? []);
  const names = Object.keys(properties);
  const fields: Field[] = [];
  const consumed = new Set<string>();

  for (const key of names) {
    const field = record(properties[key]);
    if (field === null || consumed.has(key)) continue;
    const type = typeof field.type === "string" ? field.type : "string";
    const choices = optionsOf(field) ?? (type === "boolean" ? YES_NO : null);
    const multi = type === "array";
    // 选择题的"其他"文本框是同名加后缀的字符串字段:Claude 用 `_custom`,omp 用 `__other`
    const customKey =
      choices === null
        ? null
        : (OTHER_SUFFIXES.map((suffix) => `${key}${suffix}`).find(
            (name) => properties[name] !== undefined,
          ) ?? null);
    if (customKey !== null) consumed.add(customKey);
    const header = str(field.title);
    const prompt = str(field.description);
    fields.push({
      primitive:
        type === "boolean"
          ? "boolean"
          : type === "number" || type === "integer"
            ? "number"
            : "string",
      customKey,
      question: {
        key,
        ...(header === undefined ? {} : { header }),
        ...(prompt === undefined ? {} : { prompt }),
        kind: choices === null ? "text" : multi ? "multi" : "single",
        options: choices ?? [],
        allowOther: choices === null || customKey !== null,
        ...(required.has(key) ? { required: true } : {}),
      },
    });
  }
  const questions = fields.map((field) => field.question);
  const byKey = new Map(fields.map((field) => [field.question.key, field]));

  return {
    title: str(params.message) ?? "",
    questions,
    result(optionId, answers) {
      if (optionId === QUESTION_SKIP_OPTION) return { action: "decline" };
      if (optionId !== QUESTION_SUBMIT_OPTION) return { action: "cancel" };
      const content: Record<string, unknown> = {};
      for (const answer of answers ?? []) {
        const field = byKey.get(answer.key);
        if (field === undefined) continue;
        const other = answer.other?.trim() ?? "";
        const { question } = field;
        if (question.kind === "text") {
          if (other === "") continue;
          if (field.primitive === "number") {
            const number = Number(other);
            if (Number.isFinite(number)) content[question.key] = number;
          } else content[question.key] = other;
          continue;
        }
        const known = new Set(question.options.map((option) => option.value));
        const picked = answer.values.filter((value) => known.has(value));
        if (question.kind === "multi") {
          if (picked.length > 0) content[question.key] = picked;
        } else if (picked.length > 0) {
          const first = picked[0]!;
          content[question.key] = field.primitive === "boolean" ? first === "true" : first;
        }
        if (other !== "" && field.customKey !== null) content[field.customKey] = other;
      }
      return { action: "accept", content };
    },
  };
}
