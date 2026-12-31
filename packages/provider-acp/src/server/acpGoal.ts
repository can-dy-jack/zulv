/**
 * 停止一个在追目标(`/goal`)的回合时,`session/cancel` 只停当前这轮,下一条消息跑完目标又接着追,所以还要调
 * `_session/goal`。agent 不向我们报目标状态(只发给声明了 JetBrains AIR 的客户端),这里从发出去的命令和
 * 回合的起止推断"此刻停下的回合是不是在追目标"。推断错了不只是多调一次:codex 会把已完成的目标改成暂停。
 *
 * - `claude`(claude-agent-acp):整个目标在一个 prompt 里跑完,回合正常结束就是目标结束了;只能清除。
 * - `codex`(codex-acp):续轮是自发回合;用户发得出下一条普通消息,说明续轮已经停了。可以暂停。
 */
export type GoalStop = "claude" | "codex";

export interface Goal {
  /** 目标原文;`/goal resume` 接回来的不知道原文,是空串。 */
  readonly objective: string;
  /** 现在这个回合在追它。 */
  readonly live: boolean;
}

const CLEAR_WORDS: Readonly<Record<GoalStop, ReadonlySet<string>>> = {
  claude: new Set(["clear", "stop", "off", "reset", "none", "cancel"]),
  codex: new Set(["clear", "pause"]),
};

/** 发给 agent 一条消息(开新回合,或插话被当命令执行)之后的目标。 */
export function goalOnPrompt(kind: GoalStop, goal: Goal | null, text: string): Goal | null {
  const argument = /^\/goal(?:\s+([\s\S]*))?$/.exec(text.trim())?.[1]?.trim() ?? "";
  if (argument === "") {
    // 普通消息(或只查状态的 `/goal`):claude 的目标还在的话会接着追;codex 要等自发回合出现才知道
    return goal === null || kind === "claude" ? goal : { ...goal, live: false };
  }
  if (CLEAR_WORDS[kind].has(argument.toLowerCase())) return null;
  if (kind === "codex" && argument.toLowerCase() === "resume")
    return { objective: goal?.objective ?? "", live: true };
  return { objective: argument, live: true };
}

export const goalOnAutonomousTurn = (goal: Goal | null): Goal | null =>
  goal === null ? null : { ...goal, live: true };

/** 回合没被停止、也没被上限截住地结束了。 */
export const goalOnCompleted = (kind: GoalStop, goal: Goal | null): Goal | null =>
  kind === "claude" ? null : goal;

/** 停止当前回合时要对目标做什么。 */
export const goalStopAction = (kind: GoalStop, goal: Goal | null): "pause" | "clear" | null =>
  goal?.live === true ? (kind === "codex" ? "pause" : "clear") : null;
