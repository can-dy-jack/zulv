import type { Command, Run } from "@zulv/contracts";
import { ArrowUp, Square, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import styles from "./Composer.module.css";

interface ComposerProps {
  readonly activeRun: Run | undefined;
  /** 排队中的消息(按先后顺序),轮到时自动开始。 */
  readonly queuedRuns: ReadonlyArray<Run>;
  readonly onCancelQueued: (run: Run) => void;
  readonly unconfirmed: ReadonlyArray<Command>;
  readonly commandError: string | null;
  readonly disabled: boolean;
  readonly disabledReason?: string;
  readonly onSend: (text: string) => void;
  readonly onStop: (run: Run) => void;
  readonly onRetry: (commandId: string) => void;
}

const MAX_HEIGHT = 200;

export function Composer({
  activeRun,
  queuedRuns,
  onCancelQueued,
  unconfirmed,
  commandError,
  disabled,
  disabledReason,
  onSend,
  onStop,
  onRetry,
}: ComposerProps) {
  const [draft, setDraft] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const empty = draft.trim() === "";

  // 输入框随内容长高,到上限后内部滚动
  useLayoutEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
  }, [draft]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    if (text === "") return;
    onSend(text);
    setDraft("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <form className={styles.root} onSubmit={submit}>
      {unconfirmed.map((command) => (
        <div key={command.commandId} className={styles.notice}>
          未确认的操作(连接中断,结果未知)
          <button type="button" onClick={() => onRetry(command.commandId)}>
            重试
          </button>
        </div>
      ))}
      {commandError !== null && <div className="form-error">{commandError}</div>}
      <div className={styles.box} data-disabled={disabled}>
        {queuedRuns.length > 0 && (
          <ul className={styles.queue}>
            {queuedRuns.map((run, index) => (
              <li key={run.id} className={styles.queued}>
                <span className={styles.queuedLabel}>排队 {index + 1}</span>
                <span className={styles.queuedText}>{run.queuedText}</span>
                <button
                  type="button"
                  className={styles.iconButton}
                  aria-label="取消排队"
                  title="取消排队"
                  onClick={() => onCancelQueued(run)}
                >
                  <X size={14} strokeWidth={1.75} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={textarea}
          className={styles.input}
          rows={1}
          placeholder={disabled ? disabledReason : "输入消息…"}
          aria-label="消息"
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className={styles.bar}>
          <span className={styles.hint}>Enter 发送 · Shift+Enter 换行</span>
          <span className={styles.actions}>
            {activeRun !== undefined && (
              <button
                type="button"
                className={styles.stop}
                disabled={activeRun.stopRequested}
                aria-label={activeRun.stopRequested ? "正在停止" : "停止"}
                title={activeRun.stopRequested ? "正在停止" : "停止"}
                onClick={() => onStop(activeRun)}
              >
                <Square size={12} strokeWidth={0} fill="currentColor" aria-hidden />
              </button>
            )}
            <button
              type="submit"
              className={`${styles.send} primary`}
              disabled={disabled || empty}
              aria-label={activeRun === undefined ? "发送" : "排队发送"}
              title={activeRun === undefined ? "发送" : "排队发送(当前这轮结束后自动开始)"}
            >
              <ArrowUp size={16} strokeWidth={2} aria-hidden />
            </button>
          </span>
        </div>
      </div>
    </form>
  );
}
