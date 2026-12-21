/**
 * codex-acp 对不是 AIR 的客户端,把回合里的一部分错误放在 `session_info_update._meta.codex.error`
 * (app-server 的 `error` 通知:`message`、`additionalDetails`、`codexErrorInfo`,外加 `turnId`、`willRetry`)。
 * 只有两种会走这里:要重试的(流断了重连,`message` 是 `Reconnecting... 2/5`,真正的原因在 `additionalDetails`)
 * 和不是当前回合的错误。当前回合最终失败的原因 codex-acp 写成一段没有 `messageId` 的回复正文,不走这里。
 */
export interface CodexError {
  /** 给用户看的一句:有 `additionalDetails` 用它,否则用 `message`。 */
  readonly text: string;
  readonly willRetry: boolean;
  /** `Reconnecting... 2/5` 里的第几次、一共几次;别的写法(`Reconnecting... waiting for network`)没有。 */
  readonly attempt?: number;
  readonly maxAttempts?: number;
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** `session_info_update` 的 `_meta` → 错误;没有或认不出是 null。 */
export function parseCodexError(meta: unknown): CodexError | null {
  const error = record(record(record(meta)?.["codex"])?.["error"]);
  if (error === null) return null;
  const message = text(error["message"]);
  const details = text(error["additionalDetails"]);
  const shown = details ?? message;
  if (shown === undefined) return null;
  const willRetry = error["willRetry"] === true;
  const counts = willRetry && message !== undefined ? /(\d+)\s*\/\s*(\d+)/.exec(message) : null;
  const attempt = counts === null ? 0 : Number(counts[1]);
  const maxAttempts = counts === null ? 0 : Number(counts[2]);
  return {
    text: shown,
    willRetry,
    ...(attempt > 0 && maxAttempts >= attempt ? { attempt, maxAttempts } : {}),
  };
}
