import type { Command, Run } from "@zulv/contracts";
import { ArrowUp, CircleAlert, LoaderCircle, Square, TriangleAlert, X } from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { useTranslation } from "../i18n/index.ts";
import { isSendKeyEvent, sendKeyLabel, useSendKey } from "./sendKey.ts";
import styles from "./Composer.module.css";
import { Button } from "../ui/Button.tsx";
import { IconSwap } from "../ui/Motion.tsx";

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

const MAX_HEIGHT = 220;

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
  // 运行中且输入为空时原位切为停止按钮;输入内容后切回排队发送
  const showStop = activeRun !== undefined && empty;
  const mac = isMacPlatform();
  const sendHint = sendKeyLabel(sendKey, mac, draft);
  const sendTitle =
    activeRun === undefined
      ? `${t("composer.send")} (${sendHint})`
      : `${t("composer.queueSendTitle")} (${sendHint})`;
  const actionIconId = showStop ? (activeRun.stopRequested ? "stopping" : "stop") : "send";

  // 输入框随内容长高,到上限后内部滚动
  useLayoutEffect(() => {
    const element = textarea.current;
    if (element === null) return;
    element.style.height = "auto";
    const next = Math.min(element.scrollHeight, MAX_HEIGHT);
    element.style.height = `${next}px`;
    element.style.overflowY = element.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [draft]);

  function submit(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    if (text === "") return;
    onSend(text);
    setDraft("");
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (isSendKeyEvent(event.nativeEvent, sendKey, mac, draft)) {
      event.preventDefault();
      submit();
    }
  }

  // 点击输入框容器的留白区域时自动聚焦文本域(避开按钮和排队区)
  function onBoxClick(event: MouseEvent<HTMLDivElement>) {
    if (disabled) return;
    const target = event.target;
    if (
      target instanceof Element &&
      target.closest(
        'button, a, input, select, textarea, [role="button"], [data-composer-queue]',
      ) !== null
    )
      return;
    if (window.getSelection()?.toString() !== "") return;
    textarea.current?.focus();
  }

  return (
    <form className={styles.root} onSubmit={submit}>
      {unconfirmed.map((command) => (
        <div key={command.commandId} className={styles.notice} role="status">
          <TriangleAlert size={14} strokeWidth={1.75} className={styles.noticeIcon} aria-hidden />
          <span className={styles.noticeText}>{t("composer.unconfirmed")}</span>
          <Button size="xs" onClick={() => onRetry(command.commandId)}>
            {t("common.retry")}
          </Button>
        </div>
      ))}
      {commandError !== null && (
        <div className={styles.error} role="alert">
          <CircleAlert size={14} strokeWidth={1.75} className={styles.errorIcon} aria-hidden />
          <span className={styles.errorText}>{commandError}</span>
        </div>
      )}
      <div className={styles.box} data-disabled={disabled} onClick={onBoxClick}>
        {queuedRuns.length > 0 && (
          <ul className={styles.queue} data-composer-queue>
            {queuedRuns.map((run, index) => (
              <li key={run.id} className={styles.queued}>
                <span className={styles.queuedLabel}>
                  {t("composer.queued", { index: index + 1 })}
                </span>
                <span className={`${styles.queuedText} selectable`} title={run.queuedText}>
                  {run.queuedText}
                </span>
                <Button
                  variant="ghost"
                  size="xs"
                  icon
                  aria-label={t("composer.cancelQueued")}
                  title={t("composer.cancelQueued")}
                  onClick={() => onCancelQueued(run)}
                >
                  <X size={13} strokeWidth={1.75} aria-hidden />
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
            {!disabled && !showStop && (
              <kbd className={styles.sendHint} data-ready={!empty || undefined} aria-hidden>
                {sendHint}
              </kbd>
            )}
            <Button
              type={showStop ? "button" : "submit"}
              variant="primary"
              icon
              round
              disabled={showStop ? disabled || activeRun.stopRequested : disabled || empty}
              aria-label={
                showStop
                  ? activeRun.stopRequested
                    ? t("composer.stopping")
                    : t("composer.stop")
                  : activeRun === undefined
                    ? t("composer.send")
                    : t("composer.queueSend")
              }
              title={
                showStop
                  ? activeRun.stopRequested
                    ? t("composer.stopping")
                    : t("composer.stop")
                  : sendTitle
              }
              onClick={showStop ? () => onStop(activeRun) : undefined}
            >
              <IconSwap id={actionIconId}>
                {showStop ? (
                  activeRun.stopRequested ? (
                    <LoaderCircle size={14} strokeWidth={2} className={styles.spin} aria-hidden />
                  ) : (
                    <Square size={11} strokeWidth={0} fill="currentColor" aria-hidden />
                  )
                ) : (
                  <ArrowUp size={16} strokeWidth={2} aria-hidden />
                )}
              </IconSwap>
            </Button>
          </span>
        </div>
      </div>
    </form>
  );
}
