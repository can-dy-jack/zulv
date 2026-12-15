import {
  QUESTION_SKIP_OPTION,
  QUESTION_SUBMIT_OPTION,
  type RuntimeAnswer,
  type RuntimeQuestion,
  type RuntimeRequest,
} from "@zulv/contracts";
import { CircleHelp } from "lucide-react";
import { memo, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./QuestionCard.module.css";
import {
  canSubmit,
  draftOf,
  toAnswers,
  toggleValue,
  type QuestionDraft,
  type QuestionDrafts,
} from "./questionAnswers.ts";

interface QuestionCardProps {
  readonly request: RuntimeRequest;
  readonly onRespond: (
    request: RuntimeRequest,
    optionId: string,
    answers?: ReadonlyArray<RuntimeAnswer>,
  ) => Promise<void>;
  /** 没有写权限的(只读)连接只能看,不能回答。 */
  readonly disabled?: boolean;
  /** 出现时把焦点拿过来(只给第一张卡):输入框里正在写东西时不抢。 */
  readonly autoFocus?: boolean;
}

/** 输入框没有焦点,或者有焦点但是空的:这时把焦点交给卡片不会打断用户。 */
function focusIsFree(): boolean {
  const active = document.activeElement;
  if (active === null || active === document.body) return true;
  return active instanceof HTMLTextAreaElement && active.matches("[data-composer]")
    ? active.value.trim() === ""
    : !(
        active instanceof HTMLElement &&
        active.closest("input, textarea, select, [contenteditable]")
      );
}

/**
 * agent 向用户提问的卡片(ACP 的表单请求,Claude 的 AskUserQuestion 走这条):每题是单选 / 多选 / 文本,
 * 选择题带一个"其他"文本框。提交把回答交回 agent;跳过(Esc)告诉 agent 用户没有回答。
 * 回答是可选的,除非 agent 把某题标成必答。
 */
export const QuestionCard = memo(function QuestionCard({
  request,
  onRespond,
  disabled = false,
  autoFocus = false,
}: QuestionCardProps) {
  const { t } = useTranslation();
  const questions = request.questions ?? [];
  const [drafts, setDrafts] = useState<QuestionDrafts>({});
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const baseId = useId();
  const inert = busy || disabled;
  const ready = canSubmit(questions, drafts);

  useLayoutEffect(() => {
    const root = rootRef.current;
    if (autoFocus && !disabled && focusIsFree())
      root
        ?.querySelector<HTMLElement>("input:not([disabled]), textarea:not([disabled])")
        ?.focus({ preventScroll: true });
    // 回答完卡片消失:焦点还在卡片里就交回输入框,不掉到 body 上
    return () => {
      if (root?.contains(document.activeElement))
        document.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.focus();
    };
    // 只在卡片出现时拿一次焦点
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const patch = (key: string, next: QuestionDraft) =>
    setDrafts((current) => ({ ...current, [key]: next }));

  async function send(optionId: string) {
    if (inert) return;
    if (optionId === QUESTION_SUBMIT_OPTION && !ready) return;
    setBusy(true);
    try {
      await onRespond(
        request,
        optionId,
        optionId === QUESTION_SUBMIT_OPTION ? toAnswers(questions, drafts) : undefined,
      );
    } finally {
      setBusy(false);
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      void send(QUESTION_SKIP_OPTION);
    } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      void send(QUESTION_SUBMIT_OPTION);
    }
  };

  const multiple = questions.length > 1;
  return (
    <div
      ref={rootRef}
      className={styles.root}
      role="group"
      aria-label={t("question.title")}
      data-busy={busy || undefined}
      data-question-card
      onKeyDown={onKeyDown}
    >
      <div className={styles.head}>
        <CircleHelp size={16} strokeWidth={1.75} aria-hidden />
        <span>{t("question.title")}</span>
      </div>
      <div className={`${styles.message} selectable`}>{request.title}</div>
      {questions.map((question, index) => (
        <QuestionBlock
          key={question.key}
          question={question}
          draft={draftOf(drafts, question.key)}
          inputId={`${baseId}-${index}`}
          numbered={multiple}
          disabled={inert}
          onChange={(next) => patch(question.key, next)}
        />
      ))}
      <div className={styles.footer}>
        {!disabled && (
          <span className={styles.hint} aria-hidden>
            <kbd>Esc</kbd> {t("question.hintSkip")}
            <kbd>⌘↵</kbd> {t("question.hintSubmit")}
          </span>
        )}
        <Button
          variant="ghost"
          size="sm"
          disabled={inert}
          data-question-skip
          onClick={() => void send(QUESTION_SKIP_OPTION)}
        >
          {t("question.skip")}
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={inert || !ready}
          data-question-submit
          onClick={() => void send(QUESTION_SUBMIT_OPTION)}
        >
          {t("question.submit")}
        </Button>
      </div>
    </div>
  );
});

function QuestionBlock({
  question,
  draft,
  inputId,
  numbered,
  disabled,
  onChange,
}: {
  readonly question: RuntimeQuestion;
  readonly draft: QuestionDraft;
  readonly inputId: string;
  readonly numbered: boolean;
  readonly disabled: boolean;
  readonly onChange: (next: QuestionDraft) => void;
}) {
  const { t } = useTranslation();
  const choice = question.kind !== "text";
  return (
    <fieldset className={styles.question} disabled={disabled} data-question={question.key}>
      {(question.header !== undefined || (numbered && question.prompt !== undefined)) && (
        <legend className={styles.legend}>
          {question.header !== undefined && (
            <span className={styles.header}>{question.header}</span>
          )}
          {numbered && question.prompt !== undefined && (
            <span className={`${styles.prompt} selectable`}>{question.prompt}</span>
          )}
        </legend>
      )}
      {!numbered && question.prompt !== undefined && (
        <div className={`${styles.prompt} selectable`}>{question.prompt}</div>
      )}
      {choice && (
        <div className={styles.options} role={question.kind === "multi" ? "group" : "radiogroup"}>
          {question.options.map((option) => {
            const checked = draft.values.includes(option.value);
            return (
              <label
                key={option.value}
                className={styles.option}
                data-checked={checked || undefined}
              >
                <input
                  type={question.kind === "multi" ? "checkbox" : "radio"}
                  name={inputId}
                  className={styles.control}
                  checked={checked}
                  data-question-option={option.value}
                  // 单选的 radio 点已选中的那项不会触发 change,所以用 click 统一处理(能取消)
                  onChange={() => {}}
                  onClick={() => onChange(toggleValue(question, draft, option.value))}
                />
                <span className={styles.optionText}>
                  <span className={styles.label}>{option.label}</span>
                  {option.description !== undefined && (
                    <span className={styles.description}>{option.description}</span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}
      {question.allowOther && (
        <input
          type="text"
          className={styles.other}
          value={draft.other}
          data-question-other
          placeholder={choice ? t("question.other") : t("question.answer")}
          aria-label={choice ? t("question.other") : (question.header ?? question.prompt ?? "")}
          onChange={(event) => onChange({ ...draft, other: event.target.value })}
        />
      )}
    </fieldset>
  );
}
