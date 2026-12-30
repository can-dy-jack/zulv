import type { HookEvent } from "./hooks.ts";
import { isRecord } from "./spec.ts";

/** 一个处理器成功返回的决定(§7.3.4–7.3.8);`null` 是不表态(没有输出或只有空白)。 */
export type HookDecision =
  | { readonly kind: "context"; readonly context: string }
  | { readonly kind: "deny"; readonly reason: string }
  | { readonly kind: "allow" }
  | { readonly kind: "continue"; readonly reason: string };

export type HookOutputResult =
  | { readonly ok: true; readonly decision: HookDecision | null }
  | { readonly ok: false; readonly error: string };

const nonempty = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

const exactly = (value: Record<string, unknown>, keys: ReadonlyArray<string>): boolean => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => own.includes(key));
};

/**
 * 校验退出码 0 的处理器的标准输出(§7.3.3):空白是不表态;否则必须正好是一个符合这个事件输出形状的
 * JSON 对象,`{}` 也不合格。
 */
export function parseHookOutput(event: HookEvent, stdout: string): HookOutputResult {
  if (stdout.trim() === "") return { ok: true, decision: null };
  let value: unknown;
  try {
    value = JSON.parse(stdout);
  } catch {
    return { ok: false, error: "the output is not one JSON object" };
  }
  if (!isRecord(value)) return { ok: false, error: "the output is not a JSON object" };
  const context =
    exactly(value, ["additional_context"]) && nonempty(value.additional_context)
      ? ({ kind: "context", context: value.additional_context } as const)
      : null;
  switch (event) {
    case "SessionStart":
      if (context !== null) return { ok: true, decision: context };
      break;
    case "UserPromptSubmit":
      if (context !== null) return { ok: true, decision: context };
      if (
        exactly(value, ["decision", "reason"]) &&
        value.decision === "deny" &&
        nonempty(value.reason)
      )
        return { ok: true, decision: { kind: "deny", reason: value.reason } };
      break;
    case "Stop":
      if (
        exactly(value, ["decision", "reason"]) &&
        value.decision === "continue" &&
        nonempty(value.reason)
      )
        return { ok: true, decision: { kind: "continue", reason: value.reason } };
      break;
    case "PreToolUse":
      if (exactly(value, ["decision"]) && value.decision === "allow")
        return { ok: true, decision: { kind: "allow" } };
      if (
        exactly(value, ["decision", "reason"]) &&
        value.decision === "deny" &&
        nonempty(value.reason)
      )
        return { ok: true, decision: { kind: "deny", reason: value.reason } };
      break;
    case "PostToolUse":
      if (context !== null) return { ok: true, decision: context };
      break;
  }
  return { ok: false, error: `the output does not match the ${event} result shape` };
}

/** 一个处理器的结局:成功(带决定或不表态)或失败。`failClosed`:插件开了"失败即拒绝"。 */
export interface HandlerOutcome {
  readonly plugin: string;
  readonly decision: HookDecision | null;
  readonly failed: boolean;
  readonly failClosed: boolean;
  /** 管理员给这个插件打开了"允许自动放行"(design.md §2.4);没打开时它的 allow 不算数。 */
  readonly allowAutoApprove?: boolean;
}

/** 合并后的结果。拒绝时不带上下文(§7.3.5:被拒的请求返回的上下文不能交给任何 agent)。 */
export type MergedHooks =
  | {
      readonly kind: "deny";
      /** `failed`:这一条不是处理器的拒绝,是开了"失败即拒绝"的插件失败了。 */
      readonly reasons: ReadonlyArray<{ plugin: string; reason: string; failed?: true }>;
    }
  | {
      readonly kind: "continue";
      readonly reasons: ReadonlyArray<{ plugin: string; reason: string }>;
    }
  /** PreToolUse:没有拒绝,有打开了自动放行的插件放行。 */
  | { readonly kind: "allow"; readonly plugins: ReadonlyArray<string> }
  | {
      readonly kind: "proceed";
      readonly contexts: ReadonlyArray<{ plugin: string; context: string }>;
    };

/**
 * 合并一个事件所有处理器的结果(§2.1、§7.3):任一拒绝即拒绝(开了"失败即拒绝"的插件失败也算,
 * 对 UserPromptSubmit 和 PreToolUse);PreToolUse 有打开了自动放行的插件 allow 就放行;
 * 任一 continue 就续轮并带上所有理由;否则带上所有上下文。
 */
export function mergeHookOutcomes(
  event: HookEvent,
  outcomes: ReadonlyArray<HandlerOutcome>,
  failureReason: (plugin: string) => string,
): MergedHooks {
  if (event === "UserPromptSubmit" || event === "PreToolUse") {
    const denied = outcomes.flatMap((outcome) =>
      outcome.decision?.kind === "deny"
        ? [{ plugin: outcome.plugin, reason: outcome.decision.reason }]
        : outcome.failed && outcome.failClosed
          ? [
              {
                plugin: outcome.plugin,
                reason: failureReason(outcome.plugin),
                failed: true as const,
              },
            ]
          : [],
    );
    if (denied.length > 0) return { kind: "deny", reasons: denied };
  }
  if (event === "PreToolUse") {
    const allowed = outcomes.flatMap((outcome) =>
      outcome.decision?.kind === "allow" && outcome.allowAutoApprove === true
        ? [outcome.plugin]
        : [],
    );
    return allowed.length > 0
      ? { kind: "allow", plugins: allowed }
      : { kind: "proceed", contexts: [] };
  }
  if (event === "Stop") {
    const reasons = outcomes.flatMap((outcome) =>
      outcome.decision?.kind === "continue"
        ? [{ plugin: outcome.plugin, reason: outcome.decision.reason }]
        : [],
    );
    if (reasons.length > 0) return { kind: "continue", reasons };
  }
  return {
    kind: "proceed",
    contexts: outcomes.flatMap((outcome) =>
      outcome.decision?.kind === "context"
        ? [{ plugin: outcome.plugin, context: outcome.decision.context }]
        : [],
    ),
  };
}

/** 交给 agent 的补充上下文:放在用户消息后面(斜杠命令要在最前面才认得出)。 */
export function withHookContext(
  text: string,
  contexts: ReadonlyArray<{ readonly plugin: string; readonly context: string }>,
): string {
  if (contexts.length === 0) return text;
  const blocks = contexts.map(
    (item) =>
      `<plugin-hook-context plugin="${item.plugin}">\n${item.context.trim()}\n</plugin-hook-context>`,
  );
  return `${text}\n\n${blocks.join("\n\n")}`;
}

/** Stop 续轮发给 agent 的内容。 */
export function continuationPrompt(
  reasons: ReadonlyArray<{ readonly plugin: string; readonly reason: string }>,
): string {
  return [
    "Plugin hooks asked you to continue before finishing:",
    ...reasons.map((item) => `- (${item.plugin}) ${item.reason.trim()}`),
  ].join("\n");
}
