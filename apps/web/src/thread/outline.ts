import {
  isActiveRunStatus,
  isCompactRun,
  type Checkpoint,
  type Run,
  type RunDigest,
  type TurnItem,
} from "@zulv/contracts";
import { stripMarkdown } from "./timelineRows.ts";

/** 用户消息少于这么多条时不显示目录(照 Codex)。 */
export const OUTLINE_MIN_ENTRIES = 4;

const LABEL_MAX = 200;
const REPLY_MAX = 400;

/** 对话目录的一项:一条用户消息和它那一轮的概况(照 Codex 的 thread-user-message-navigation-rail)。 */
export interface OutlineEntry {
  /** 用户消息条目的 id,也是跳转锚点(回合容器的 `data-outline-id`)。 */
  readonly id: string;
  /** 这一轮的 run(还没挂上时,跳转要先把窗口切过去)。 */
  readonly runId: string;
  /** 消息正文压成一行。 */
  readonly label: string;
  readonly images: number;
  /** 用户消息的时间(ISO)。 */
  readonly at: string;
  /** 这一轮最后一条回复的纯文本;还没有时为 ""。 */
  readonly reply: string;
  readonly running: boolean;
  readonly changes: {
    readonly files: number;
    readonly additions: number;
    readonly deletions: number;
  } | null;
}

/** 回复的纯文本预览:去掉代码围栏行、表格竖线和行内 Markdown 标记。 */
export function plainPreview(markdown: string, max: number): string {
  const text = stripMarkdown(
    markdown
      .slice(0, max * 4)
      .replace(/^[ \t]*(?:`{3,}|~{3,}).*$/gm, "")
      .replace(/^[ \t]*\|?[ \t:|-]+\|[ \t:|-]*$/gm, "")
      .replace(/\|/g, " ")
      .replace(/^[ \t]*>[ \t]?/gm, ""),
  );
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/**
 * 每条用户消息一项,按 run 的顺序。长对话分页时还没加载的 run 用快照里的摘要(`olderRuns`),目录始终完整。
 */
export function buildOutline(input: {
  readonly items: ReadonlyArray<TurnItem>;
  readonly runs: ReadonlyArray<Run>;
  readonly checkpoints: ReadonlyArray<Checkpoint>;
  readonly olderRuns?: ReadonlyArray<RunDigest>;
}): OutlineEntry[] {
  const runById = new Map(input.runs.map((run) => [run.id, run]));
  const replies = new Map<string, string>();
  for (const item of input.items)
    if (item.type === "assistant_message" && item.text.trim() !== "")
      replies.set(item.runId, item.text);
  const sources: Array<{ readonly item: TurnItem; readonly reply: string | undefined }> = [];
  for (const digest of input.olderRuns ?? [])
    if (digest.lead?.type === "user_message")
      sources.push({ item: digest.lead, reply: digest.reply === "" ? undefined : digest.reply });
  for (const item of input.items)
    if (item.type === "user_message") sources.push({ item, reply: replies.get(item.runId) });
  const order = (runId: string) => runById.get(runId)?.ordinal ?? Number.MAX_SAFE_INTEGER;
  if (input.olderRuns !== undefined && input.olderRuns.length > 0)
    sources.sort((a, b) => order(a.item.runId) - order(b.item.runId));
  const entries: OutlineEntry[] = [];
  for (const { item, reply } of sources) {
    const run = runById.get(item.runId);
    if (run !== undefined && isCompactRun(run)) continue;
    const label = item.text.replace(/\s+/g, " ").trim();
    const checkpoint = input.checkpoints.find((candidate) => candidate.runId === item.runId);
    entries.push({
      id: item.id,
      runId: item.runId,
      label: label.length > LABEL_MAX ? `${label.slice(0, LABEL_MAX).trimEnd()}…` : label,
      images: item.attachments?.length ?? 0,
      at: item.updatedAt,
      reply: reply === undefined ? "" : plainPreview(reply, REPLY_MAX),
      running: run !== undefined && isActiveRunStatus(run.status),
      changes:
        checkpoint === undefined || checkpoint.files.length === 0
          ? null
          : {
              files: checkpoint.files.length,
              additions: checkpoint.files.reduce((sum, file) => sum + file.additions, 0),
              deletions: checkpoint.files.reduce((sum, file) => sum + file.deletions, 0),
            },
    });
  }
  return entries;
}
