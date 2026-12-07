import type { Command, Run } from "@zulv/contracts";
import { ArrowUp, Square, X } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { isSendKeyEvent, useSendKey } from "./sendKey.ts";
import styles from "./Composer.module.css";
import { Button } from "../ui/Button.tsx";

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
  /** 底栏左边的控件(agent 选择 / 标签),排在快捷键提示前面。 */
  readonly leading?: ReactNode;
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
  leading,
}: ComposerProps) {
  const { t } = useTranslation();
  const sendKey = useSendKey();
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
    if (isSendKeyEvent(event.nativeEvent, sendKey, isMacPlatform(), draft)) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <form className={styles.root} onSubmit={submit}>
      {unconfirmed.map((command) => (
        <div key={command.commandId} className={styles.notice}>
          {t("composer.unconfirmed")}
          <Button size="xs" onClick={() => onRetry(command.commandId)}>
            {t("common.retry")}
          </Button>
        </div>
      ))}
      {commandError !== null && <div className="form-error">{commandError}</div>}
      <div className={styles.box} data-disabled={disabled}>
        {queuedRuns.length > 0 && (
          <ul className={styles.queue}>
            {queuedRuns.map((run, index) => (
              <li key={run.id} className={styles.queued}>
                <span className={styles.queuedLabel}>
                  {t("composer.queued", { index: index + 1 })}
                </span>
                <span className={styles.queuedText}>{run.queuedText}</span>
                <Button
                  variant="ghost"
                  size="xs"
                  icon
                  aria-label={t("composer.cancelQueued")}
                  title={t("composer.cancelQueued")}
                  onClick={() => onCancelQueued(run)}
                >
                  <X size={14} strokeWidth={1.75} aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          ref={textarea}
          className={styles.input}
          rows={1}
          placeholder={disabled ? disabledReason : t("composer.placeholder")}
          aria-label={t("composer.label")}
          data-composer
          value={draft}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className={styles.bar}>
          <span className={styles.lead}>{leading}</span>
          <span className={styles.actions}>
            {activeRun !== undefined && (
              <Button
                variant="outline"
                icon
                round
                disabled={activeRun.stopRequested}
                aria-label={activeRun.stopRequested ? t("composer.stopping") : t("composer.stop")}
                title={activeRun.stopRequested ? t("composer.stopping") : t("composer.stop")}
                onClick={() => onStop(activeRun)}
              >
                <Square size={12} strokeWidth={0} fill="currentColor" aria-hidden />
              </Button>
            )}
            <Button
              type="submit"
              variant="primary"
              icon
              round
              disabled={disabled || empty}
              aria-label={activeRun === undefined ? t("composer.send") : t("composer.queueSend")}
              title={activeRun === undefined ? t("composer.send") : t("composer.queueSendTitle")}
            >
              <ArrowUp size={16} strokeWidth={2} aria-hidden />
            </Button>
          </span>
        </div>
      </div>
    </form>
  );
}
