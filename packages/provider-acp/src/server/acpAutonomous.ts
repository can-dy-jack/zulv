/**
 * agent 自己发起的回合(Codex 的 goal 续轮、后台任务):没有 `session/prompt`,所以也没有 `stopReason`。
 * ACP v1 没有标准信号,目前只认 codex-acp 的 `thread/status/changed`,它会转成
 * `session_info_update`,状态在 `_meta.codex.threadStatus.type`。连这个信号都没有的,只有开了 `quietTurns` 的
 * (opencode)按回合外到的输出开、按安静收尾(`QUIET_TURN_END_MS`);别的 agent 这个功能不生效。
 */

/** 回合之间 `idle` 和下一个 `active` 常常同一毫秒到:`idle` 之后等这么久没有 `active`,才算自发回合结束。 */
export const AUTONOMOUS_IDLE_GRACE_MS = 1200;

/**
 * 没有忙 / 闲信号的 agent(`quietTurns`,opencode)自己续的回合:这么久没有新的更新、也没有在跑的工具,就算结束。
 * 判早了只是把一轮拆成两个自发回合,不丢内容。
 */
export const QUIET_TURN_END_MS = 5000;

const IDLE_STATUSES: ReadonlySet<string> = new Set(["idle", "notLoaded", "systemError"]);

/** 这条会话更新报了 agent 在忙(true)、空闲(false),或者没说(null)。 */
export function agentBusyOf(update: {
  readonly sessionUpdate?: string | undefined;
  readonly _meta?: unknown;
}): boolean | null {
  if (update.sessionUpdate !== "session_info_update") return null;
  const codex = (update._meta as { codex?: { threadStatus?: { type?: unknown } } } | null)?.codex;
  const type = codex?.threadStatus?.type;
  if (type === "active") return true;
  return typeof type === "string" && IDLE_STATUSES.has(type) ? false : null;
}

export interface AutonomousState {
  /** 有 `session/prompt` 在跑,并且它的回合还没被 `idle` 宣告结束。 */
  readonly prompt: boolean;
  /** 有一个 agent 自己开始的回合开着。 */
  readonly auto: boolean;
  /** 当前 prompt 期间见过 `idle`:它的回合已经结束了,只是响应还没到。 */
  readonly idleSeen: boolean;
}

/**
 * start:开一个自发回合;handoff:prompt 的回合早已结束(`idle`)、响应还没到,agent 就又开了新回合,
 * 先结束 prompt 的 run 再开自发回合(响应和后面的正文常常在同一个数据块里到,不能等响应);
 * resume:自发回合继续(取消结束的倒计时);settle:自发回合可能结束了(开始倒计时)。
 */
export type AutonomousAction = "start" | "handoff" | "resume" | "settle" | null;

export const freshAutonomous = (): AutonomousState => ({
  prompt: false,
  auto: false,
  idleSeen: false,
});

export function autonomousOnBusy(
  state: AutonomousState,
  busy: boolean,
): { readonly state: AutonomousState; readonly action: AutonomousAction } {
  if (busy) {
    if (state.auto) return { state, action: "resume" };
    if (state.prompt)
      return state.idleSeen
        ? { state: { prompt: false, auto: true, idleSeen: false }, action: "handoff" }
        : { state, action: null };
    return { state: { ...state, auto: true }, action: "start" };
  }
  if (state.auto) return { state, action: "settle" };
  if (state.prompt) return { state: { ...state, idleSeen: true }, action: null };
  return { state, action: null };
}

export const autonomousOnPromptStart = (state: AutonomousState): AutonomousState => ({
  ...state,
  prompt: true,
  idleSeen: false,
});

/** prompt 的响应到了:它的回合不再有效(已经交接给自发回合的话,`auto` 保持)。 */
export const autonomousOnPromptEnd = (state: AutonomousState): AutonomousState => ({
  ...state,
  prompt: false,
  idleSeen: false,
});

export const autonomousOnAutoEnd = (state: AutonomousState): AutonomousState => ({
  ...state,
  auto: false,
});
