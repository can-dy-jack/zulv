/**
 * 手动压缩(`/compact`)的命令和结果。会发 `compaction_update` 的 agent(Claude、Codex)用不到这里;
 * omp 的手动压缩不发任何结构化进展(`_omp/compaction/*` 只报自动压缩),结果只是一句话
 * (`slash-commands/builtin-lifecycle.ts`,2026-12 读 omp 19.8 源码核对),这里认出来。
 */

/** omp 各压缩方式完成 / 进行前的叫法(`session/compaction/labels.ts`)。 */
const DONE_LABELS = [
  "Compacted",
  "Server compacted",
  "Snapcompacted",
  "Handed off",
  "Soft compacted",
  "Spotlit",
  "Shaken",
  "Smolscanned",
];
const PENDING_LABELS = [
  "Compaction",
  "Server compaction",
  "Snapcompact",
  "Handoff",
  "Soft compaction",
  "Spotlight",
  "Shake",
  "Smolscan",
];

const alternatives = (labels: ReadonlyArray<string>) => labels.join("|");
const DONE = new RegExp(
  `^(?:${alternatives(DONE_LABELS)})\\.(?:\\s+Tokens:\\s*(\\d+)\\s*->\\s*(\\d+)\\s*\\(saved -?\\d+\\)\\.)?$`,
);
const CANCELLED = new RegExp(`^(?:${alternatives(PENDING_LABELS)}) cancelled(?::\\s*(.+))?$`);
const FAILED = new RegExp(`^(?:${alternatives(PENDING_LABELS)}) failed:\\s*(.+)$`);
/** 没压:会话太短、刚压过、smolscan 回合不够,或参数不对。 */
const SKIPPED = /^(?:Nothing to compact\b.*|Already compacted|\/compact \S+ does not take .+)$/;

export interface CompactReply {
  readonly status: "completed" | "failed" | "cancelled";
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly error?: string;
}

/** omp 对 `/compact` 的回复 → 结果;不是这种回复就是 null。 */
export function parseCompactReply(text: string): CompactReply | null {
  const line = text.trim();
  const done = DONE.exec(line);
  if (done !== null)
    return {
      status: "completed",
      ...(done[1] === undefined ? {} : { tokensBefore: Number(done[1]) }),
      ...(done[2] === undefined ? {} : { tokensAfter: Number(done[2]) }),
    };
  const failed = FAILED.exec(line);
  if (failed !== null) return { status: "failed", error: failed[1]!.trim() };
  if (CANCELLED.test(line) || SKIPPED.test(line)) return { status: "cancelled", error: line };
  return null;
}

/**
 * 发给 agent 的压缩命令。参数提示以 `[a|b|c]` 开头的(omp:`[remote|snapcompact|…] [focus]`),
 * 第一个词是这几个之一就会被当成压缩方式:保留说明恰好以它开头时加个前缀,让它整段都是说明。
 */
export function compactCommandText(
  command: string,
  instructions: string | undefined,
  hint: string | undefined,
): string {
  const text = instructions?.trim() ?? "";
  if (text === "") return `/${command}`;
  // 至少两个选项才算"方式"(`[instructions]` 这种只是参数名)
  const choices = /^\s*\[([^\]]*\|[^\]]*)\]/.exec(hint ?? "")?.[1]?.split("|") ?? [];
  const first = text.split(/\s/, 1)[0]!.toLowerCase();
  const collides = choices.some((choice) => choice.trim().toLowerCase() === first);
  return `/${command} ${collides ? `Focus: ${text}` : text}`;
}
