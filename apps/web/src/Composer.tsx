import type { Command, Run } from "@zulv/contracts";
import { useState, type FormEvent, type KeyboardEvent } from "react";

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
    <form className="composer" onSubmit={submit}>
      {queuedRuns.map((run, index) => (
        <div key={run.id} className="queued">
          <span className="queued-label">排队 {index + 1}</span>
          <span className="queued-text">{run.queuedText}</span>
          <button type="button" onClick={() => onCancelQueued(run)}>
            取消
          </button>
        </div>
      ))}
      {unconfirmed.map((command) => (
        <div key={command.commandId} className="unconfirmed">
          未确认的操作(连接中断,结果未知)
          <button type="button" onClick={() => onRetry(command.commandId)}>
            重试
          </button>
        </div>
      ))}
      {commandError !== null && <div className="form-error">{commandError}</div>}
      <div className="composer-row">
        <textarea
          rows={2}
          placeholder="输入消息,Enter 发送,Shift+Enter 换行"
          value={draft}
          disabled={disabled}
          title={disabled ? disabledReason : undefined}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="submit" disabled={disabled || draft.trim() === ""}>
          {activeRun === undefined ? "发送" : "排队发送"}
        </button>
        {activeRun !== undefined && (
          <button
            type="button"
            disabled={activeRun.stopRequested}
            onClick={() => onStop(activeRun)}
          >
            {activeRun.stopRequested ? "正在停止" : "停止"}
          </button>
        )}
      </div>
    </form>
  );
}
