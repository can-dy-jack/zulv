import {
  mergeHookOutcomes,
  parseHookOutput,
  toolHookInput,
  type HandlerOutcome,
  type HookEvent,
  type MergedHooks,
  type ToolHookCall,
  type ToolHookVerdict,
} from "@zulv/plugins";
import { nowIso } from "../persistence/db.ts";
import type { HookRunRow } from "./store.ts";
import { runHookProcess, type HookInvocation } from "./runner.ts";

// zulv 自己执行的三个事件(design.md §2.1):SessionStart、UserPromptSubmit、Stop。
// 对所有 agent 一样;PreToolUse / PostToolUse 由 agent 里的桥接触发(后面的阶段)。

/** 连续续轮最多几次(design.md §2.1)。 */
export const MAX_CONTINUATIONS = 3;

export interface HookEventsDeps {
  readonly plugins: {
    hooksFor(
      projectId: string | null,
      event: HookEvent,
    ): ReadonlyArray<
      HookInvocation & { readonly failClosed: boolean; readonly allowAutoApprove: boolean }
    >;
    recordHookRun(run: HookRunRow): void;
  };
  readonly timeoutMs?: number;
}

export interface HookTarget {
  readonly projectId: string | null;
  readonly threadId: string;
  readonly agentId: string;
  /** 交给处理器的 `session_id`:agent 自己的会话 id。 */
  readonly sessionId: string;
  readonly cwd: string;
}

export type PromptOutcome =
  | {
      readonly kind: "deny";
      readonly plugin: string;
      readonly reason: string;
      /** 不是处理器拒绝的,是开了"失败即拒绝"的插件失败了。 */
      readonly failed: boolean;
    }
  | {
      readonly kind: "proceed";
      readonly contexts: ReadonlyArray<{ plugin: string; context: string }>;
    }
  | { readonly kind: "cancelled" };

export type StopOutcome =
  | {
      readonly kind: "continue";
      readonly reasons: ReadonlyArray<{ plugin: string; reason: string }>;
    }
  | { readonly kind: "none" }
  | { readonly kind: "cancelled" };

export function createHookEvents({ plugins, timeoutMs }: HookEventsDeps) {
  /** 新开、还没跑过 SessionStart 的会话(会话对象本身作键,关掉就跟着没了)。 */
  const pendingStart = new WeakSet<object>();
  /** 正在等 hook 的 run → 取消它(用户点了停止)。 */
  const waiting = new Map<string, () => void>();
  /**
   * PreToolUse 放行过的调用 → 时间。Codex 只在要弹确认时问(PermissionRequest,没有调用 id),
   * 按线程、工具名和画像(没有画像就是去掉说明的原生输入)对上;10 分钟后作废。
   */
  const allowed = new Map<string, number>();
  const ALLOW_TTL_MS = 10 * 60_000;
  const allowKey = (target: HookTarget, call: ToolHookCall): string => {
    const input = isRecordValue(call.toolInput)
      ? Object.fromEntries(Object.entries(call.toolInput).filter(([key]) => key !== "description"))
      : call.toolInput;
    return `${target.threadId}\0${call.toolName}\0${JSON.stringify(call.profile?.input ?? input)}`;
  };

  /** 跑一个事件的全部处理器(并发),逐个记录,合并结果。 */
  async function invoke(event: HookEvent, target: HookTarget, extra: Record<string, unknown>) {
    const handlers = plugins.hooksFor(target.projectId, event);
    if (handlers.length === 0) return null;
    const input = {
      hook_event_name: event,
      session_id: target.sessionId,
      cwd: target.cwd,
      ...extra,
    };
    const outcomes: HandlerOutcome[] = await Promise.all(
      handlers.map(async (handler) => {
        const result = await runHookProcess(
          handler,
          input,
          timeoutMs === undefined ? {} : { timeoutMs },
        );
        const parsed = result.ok ? parseHookOutput(event, result.stdout) : null;
        const failed = parsed === null || !parsed.ok;
        const error = !result.ok
          ? result.error
          : parsed !== null && !parsed.ok
            ? parsed.error
            : undefined;
        const decision = parsed?.ok === true ? parsed.decision : null;
        plugins.recordHookRun({
          plugin: handler.plugin,
          event,
          agentId: target.agentId,
          threadId: target.threadId,
          ms: result.ms,
          outcome: failed ? "failed" : decision === null ? "ok" : "decision",
          detail: error ?? (decision === null ? null : decisionText(decision)),
          at: nowIso(),
        });
        if (error !== undefined)
          console.warn(`plugin ${handler.plugin}: ${event} hook failed: ${error}`);
        return {
          plugin: handler.plugin,
          decision,
          failed,
          failClosed: handler.failClosed,
          allowAutoApprove: handler.allowAutoApprove,
        };
      }),
    );
    return mergeHookOutcomes(event, outcomes, (plugin) => `the ${plugin} hook failed`);
  }

  /** 等 `task`,期间用户点了停止就立刻返回 `cancelled`(处理器照样跑完,结果不用)。 */
  function cancellable<T>(runId: string, task: Promise<T>): Promise<T | "cancelled"> {
    let cancel!: () => void;
    const cancelled = new Promise<"cancelled">((resolve) => {
      cancel = () => resolve("cancelled");
    });
    waiting.set(runId, cancel);
    return Promise.race([task, cancelled]).finally(() => {
      if (waiting.get(runId) === cancel) waiting.delete(runId);
    });
  }

  return {
    /** 新开的会话(不是接回的):下一个发给它的消息之前跑 SessionStart。 */
    sessionCreated(session: object): void {
      pendingStart.add(session);
    },

    /** 这个项目里有没有 UserPromptSubmit 处理器(插话要改走排队,才能在送进去之前跑它)。 */
    hasPromptHooks(projectId: string | null): boolean {
      return plugins.hooksFor(projectId, "UserPromptSubmit").length > 0;
    },

    hasStopHooks(projectId: string | null): boolean {
      return plugins.hooksFor(projectId, "Stop").length > 0;
    },

    /** 正在等 hook 的 run 被停止:返回 true 表示由这里处理(不用再去打断 agent 的回合,它还没开始或已经结束)。 */
    cancel(runId: string): boolean {
      const cancel = waiting.get(runId);
      if (cancel === undefined) return false;
      cancel();
      return true;
    },

    /**
     * 发出一条消息之前:新会话先跑 SessionStart,再跑 UserPromptSubmit(`userRequest` 为 false 的续轮不跑)。
     * 拒绝时这条消息和返回的上下文都不交给 agent。
     */
    async beforePrompt(
      runId: string,
      target: HookTarget,
      session: object,
      prompt: string,
      userRequest: boolean,
    ): Promise<PromptOutcome> {
      const work = (async (): Promise<PromptOutcome> => {
        const contexts: Array<{ plugin: string; context: string }> = [];
        if (pendingStart.has(session)) {
          pendingStart.delete(session);
          const started = await invoke("SessionStart", target, {});
          if (started?.kind === "proceed") contexts.push(...started.contexts);
        }
        if (userRequest) {
          const submitted: MergedHooks | null = await invoke("UserPromptSubmit", target, {
            prompt,
          });
          if (submitted?.kind === "deny") {
            // 处理器自己给的理由优先;都是失败引起的才说"失败即拒绝"
            const given = submitted.reasons.filter((item) => item.failed !== true);
            const shown = given.length > 0 ? given : submitted.reasons;
            return {
              kind: "deny",
              plugin: shown[0]!.plugin,
              reason: shown.map((item) => item.reason).join("\n"),
              failed: given.length === 0,
            };
          }
          if (submitted?.kind === "proceed") contexts.push(...submitted.contexts);
        }
        return { kind: "proceed", contexts };
      })();
      const result = await cancellable(runId, work);
      return result === "cancelled" ? { kind: "cancelled" } : result;
    },

    /** 这个项目里有没有 PreToolUse / PostToolUse 处理器(要不要给 agent 接桥接)。 */
    hasToolHooks(projectId: string | null): boolean {
      return (
        plugins.hooksFor(projectId, "PreToolUse").length > 0 ||
        plugins.hooksFor(projectId, "PostToolUse").length > 0
      );
    },

    /** 桥接交过来的一次工具调用:跑处理器、合并成给 agent 的结论(§7.3.6 / §7.3.7)。 */
    async toolHook(target: HookTarget, call: ToolHookCall): Promise<ToolHookVerdict> {
      if (call.permissionOnly === true) {
        const key = allowKey(target, call);
        const at = allowed.get(key);
        if (at === undefined || Date.now() - at > ALLOW_TTL_MS) return { kind: "none" };
        allowed.delete(key);
        return { kind: "allow" };
      }
      const {
        hook_event_name: _event,
        session_id: _session,
        cwd: _cwd,
        ...extra
      } = toolHookInput(call);
      const merged = await invoke(call.event, target, extra);
      if (merged === null) return { kind: "none" };
      if (merged.kind === "deny")
        return { kind: "deny", reason: merged.reasons.map((item) => item.reason).join("\n") };
      if (merged.kind === "allow") {
        const now = Date.now();
        for (const [key, at] of allowed) if (now - at > ALLOW_TTL_MS) allowed.delete(key);
        allowed.set(allowKey(target, call), now);
        return { kind: "allow" };
      }
      if (merged.kind === "proceed" && call.event === "PostToolUse" && merged.contexts.length > 0)
        return {
          kind: "context",
          context: merged.contexts.map((item) => item.context).join("\n\n"),
        };
      return { kind: "none" };
    },

    /** 回合正常结束后:跑 Stop,有处理器要续轮就返回所有理由。 */
    async stop(
      runId: string,
      target: HookTarget,
      continuationActive: boolean,
    ): Promise<StopOutcome> {
      const work = invoke("Stop", target, { continuation_active: continuationActive }).then(
        (merged): StopOutcome =>
          merged?.kind === "continue"
            ? { kind: "continue", reasons: merged.reasons }
            : { kind: "none" },
      );
      const result = await cancellable(runId, work);
      return result === "cancelled" ? { kind: "cancelled" } : result;
    },
  };
}

export type HookEvents = ReturnType<typeof createHookEvents>;

const isRecordValue = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const decisionText = (decision: NonNullable<HandlerOutcome["decision"]>): string =>
  decision.kind === "context"
    ? `context: ${decision.context.slice(0, 200)}`
    : decision.kind === "allow"
      ? "allow"
      : `${decision.kind}: ${decision.reason.slice(0, 200)}`;
