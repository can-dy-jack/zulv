import type { RuntimeAnswer, RuntimeQuestion } from "@zulv/contracts";

/** 提问卡片里一个问题当前的填写状态。 */
export interface QuestionDraft {
  readonly values: ReadonlyArray<string>;
  readonly other: string;
}

export type QuestionDrafts = Readonly<Record<string, QuestionDraft>>;

const EMPTY: QuestionDraft = { values: [], other: "" };

export const draftOf = (drafts: QuestionDrafts, key: string): QuestionDraft => drafts[key] ?? EMPTY;

/** 点一个选项:单选是选中它(再点一次取消),多选是切换。 */
export function toggleValue(
  question: RuntimeQuestion,
  draft: QuestionDraft,
  value: string,
): QuestionDraft {
  const selected = draft.values.includes(value);
  if (question.kind === "multi")
    return {
      ...draft,
      values: selected ? draft.values.filter((v) => v !== value) : [...draft.values, value],
    };
  return { ...draft, values: selected ? [] : [value] };
}

const isAnswered = (draft: QuestionDraft): boolean =>
  draft.values.length > 0 || draft.other.trim() !== "";

/** 必答的题都答了才能提交。 */
export function canSubmit(
  questions: ReadonlyArray<RuntimeQuestion>,
  drafts: QuestionDrafts,
): boolean {
  return questions.every(
    (question) => question.required !== true || isAnswered(draftOf(drafts, question.key)),
  );
}

/** 第一个没答的必答题的序号;都答了是 -1。 */
export function firstUnanswered(
  questions: ReadonlyArray<RuntimeQuestion>,
  drafts: QuestionDrafts,
): number {
  return questions.findIndex(
    (question) => question.required === true && !isAnswered(draftOf(drafts, question.key)),
  );
}

/** 只带填了的题;选项值按问题里的顺序排。 */
export function toAnswers(
  questions: ReadonlyArray<RuntimeQuestion>,
  drafts: QuestionDrafts,
): RuntimeAnswer[] {
  const answers: RuntimeAnswer[] = [];
  for (const question of questions) {
    const draft = draftOf(drafts, question.key);
    if (!isAnswered(draft)) continue;
    const other = draft.other.trim();
    answers.push({
      key: question.key,
      values: question.options.map((o) => o.value).filter((v) => draft.values.includes(v)),
      ...(other === "" ? {} : { other }),
    });
  }
  return answers;
}
