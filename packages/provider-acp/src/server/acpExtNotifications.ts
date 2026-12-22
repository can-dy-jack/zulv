/**
 * agent 用扩展通知(方法名以 `_` 开头)报的回合内进展。ACP v1 没有自动重试、自动压缩的标准更新
 * (omp 也不发 `compaction_update`),这里只认核对过的:omp 的 `_omp/retry/start|end` 和
 * `_omp/compaction/start|end`(2026-12 读 omp 19.8 的 ACP 源码核对字段)。opencode 的重试不是扩展通知,
 * 写在 `session_info_update` 的 `_meta` 里,见 `parseOpencodeRetry`。vibe-acp 的重试是扩展通知
 * `_session/retrying`,见 `parseVibeRetrying`。fx 的重试同样写在 `session_info_update` 的 `_meta` 里,
 * 见 `parseFxRecovery`。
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

/** opencode 安排的一次重试:第几次、还要等多久、让它重试的错误。 */
export interface OpencodeRetry {
  readonly attempt: number;
  readonly delayMs?: number;
  readonly error: string;
}

/**
 * opencode 的重试状态(2026-12 读 2.5.1 的 ACP 源码核对):`session_info_update._meta["opencode/retry"]`,
 * 安排了重试时是 `{ attempt, nextRetryAt(ISO), error: { message, ... } }`,重试开始发请求时置为 null
 * (不代表成功,失败了会再安排下一次);没有最大次数。子会话的(同时带 `opencode/child-session`)不算。
 * 返回 undefined:这条更新没说重试;null:重试开始了。
 */
export function parseOpencodeRetry(meta: unknown, now: number): OpencodeRetry | null | undefined {
  const value = record(meta);
  if (value === null || !("opencode/retry" in value) || value["opencode/child-session"] != null)
    return undefined;
  const retry = value["opencode/retry"];
  if (retry === null) return null;
  const fields = record(retry);
  if (fields === null) return undefined;
  const at = typeof fields["nextRetryAt"] === "string" ? Date.parse(fields["nextRetryAt"]) : NaN;
  const error = fields["error"];
  return {
    attempt: positiveInt(fields["attempt"]) ?? 1,
    ...(Number.isNaN(at) ? {} : { delayMs: Math.max(0, at - now) }),
    error: text(error) ?? text(record(error)?.["message"]) ?? "Unknown error",
  };
}

/**
 * vibe-acp 的一次重试(3.2.3 源码核对):TurnRetrying 时发扩展通知 `_session/retrying`,只有
 * `category`(rate_limited / server_error / timed_out / connection / unknown)和 `detail`,没有次数、
 * 没有等待时长、也没有结束通知——和 Codex 的重连一样,得靠 implicit 等模型输出推断成功。
 */
export interface VibeRetrying {
  readonly category: string;
  readonly detail: string;
}

export function parseVibeRetrying(
  method: string,
  params: unknown,
  sessionId: string,
): VibeRetrying | null {
  if (method !== "_session/retrying") return null;
  const value = record(params);
  if (value === null || value["sessionId"] !== sessionId) return null;
  return {
    category: text(value["category"]) ?? "unknown",
    detail: text(value["detail"]) ?? "",
  };
}

/**
 * fx 的一次模型请求恢复(0.0.20 实测 probe):`session_info_update._meta.fx.modelResponseRecovery`,
 * 形状 `{ state: "waiting" | "retrying", attempt, cause, message }`。waiting 是重试前的倒计时
 * (message 里带着 "Offline · retrying in 3s (try 36)" 这样的原文),retrying 是请求已经发出——
 * 和 opencode 的 null 一样,之后有了模型输出就算成功。没有结束通知、没有最大次数;attempt 从 1 开始,
 * 就是第几次重试(message 里的 try 号比它大 1,是把最初那次请求也算进去了)。
 */
export interface FxRecovery {
  readonly state: "waiting" | "retrying";
  readonly attempt: number;
  /** 让它重试的原因分类(offline / rate_limited 之类),界面当错误原文显示。 */
  readonly cause: string;
  /** 只有 waiting 有:从 message 原文里解析出的倒计时;解析不出就没有(照 Codex 的不写秒数处理)。 */
  readonly delayMs?: number;
}

export function parseFxRecovery(meta: unknown): FxRecovery | null {
  const fx = record(record(meta)?.["fx"]);
  const fields = record(fx?.["modelResponseRecovery"]);
  if (fields === null) return null;
  const state = fields["state"];
  if (state !== "waiting" && state !== "retrying") return null;
  const message = text(fields["message"]) ?? "";
  const countdown = /retrying in (\d+)s/.exec(message);
  return {
    state,
    attempt: positiveInt(fields["attempt"]) ?? 1,
    cause: text(fields["cause"]) ?? "unknown",
    ...(state === "waiting" && countdown !== null ? { delayMs: Number(countdown[1]) * 1000 } : {}),
  };
}
