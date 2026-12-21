/**
 * agent 用扩展通知(方法名以 `_` 开头)报的回合内进展。ACP v1 没有自动重试、自动压缩的标准更新
 * (omp 也不发 `compaction_update`),这里只认核对过的:omp 的 `_omp/retry/start|end` 和
 * `_omp/compaction/start|end`(2026-12 读 omp 19.8 的 ACP 源码核对字段)。
 */
export type ExtProgress =
  | {
      readonly kind: "retry.start";
      readonly attempt: number;
      readonly maxAttempts?: number;
      readonly delayMs?: number;
      readonly error: string;
    }
  | {
      readonly kind: "retry.end";
      readonly attempt?: number;
      readonly success: boolean;
      readonly finalError?: string;
    }
  | { readonly kind: "compaction.start" }
  | {
      readonly kind: "compaction.end";
      readonly status: "completed" | "failed" | "cancelled";
      readonly tokensBefore?: number;
      readonly error?: string;
    };

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const positiveInt = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;

const nonNegative = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** 认得的扩展通知 → 进展;别的方法、别的会话的、字段不对的都是 null。 */
export function parseExtProgress(
  method: string,
  params: unknown,
  sessionId: string,
): ExtProgress | null {
  const value = record(params);
  if (value === null || value["sessionId"] !== sessionId) return null;
  switch (method) {
    case "_omp/retry/start": {
      const maxAttempts = positiveInt(value["maxAttempts"]);
      const delayMs = nonNegative(value["delayMs"]);
      return {
        kind: "retry.start",
        attempt: positiveInt(value["attempt"]) ?? 1,
        ...(maxAttempts === undefined ? {} : { maxAttempts }),
        ...(delayMs === undefined ? {} : { delayMs }),
        error: text(value["errorMessage"]) ?? "Unknown error",
      };
    }
    case "_omp/retry/end": {
      const attempt = positiveInt(value["attempt"]);
      const finalError = text(value["finalError"]);
      return {
        kind: "retry.end",
        ...(attempt === undefined ? {} : { attempt }),
        success: value["success"] === true,
        ...(finalError === undefined ? {} : { finalError }),
      };
    }
    case "_omp/compaction/start":
      return { kind: "compaction.start" };
    case "_omp/compaction/end": {
      const error = text(value["errorMessage"]);
      const tokensBefore = nonNegative(value["tokensBefore"]);
      // aborted:被打断或扩展取消;skipped:准备好时会话已经变了(换了模型、分支),这次没压
      const status =
        error !== undefined
          ? "failed"
          : value["aborted"] === true || value["skipped"] === true
            ? "cancelled"
            : "completed";
      return {
        kind: "compaction.end",
        status,
        ...(tokensBefore === undefined ? {} : { tokensBefore }),
        ...(error === undefined ? {} : { error }),
      };
    }
    default:
      return null;
  }
}
