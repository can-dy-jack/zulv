import {
  isCompactRun,
  isInlineImage,
  type PlanEntry,
  type Run,
  type TurnItem,
} from "@zulv/contracts";

export interface ThreadMarkdownLabels {
  readonly user: string;
  readonly assistant: string;
  readonly interrupted: string;
  readonly failed: string;
  /** 附件占位,`{name}` 换成文件名;`image` 区分图片和文件。 */
  readonly attachment: (name: string, image: boolean) => string;
}

export interface ThreadMarkdownInput {
  readonly title: string;
  /** 标题下面的一行说明(项目、导出时间);空就不写。 */
  readonly subtitle: string;
  readonly runs: ReadonlyArray<Run>;
  readonly items: ReadonlyArray<TurnItem>;
  readonly labels: ThreadMarkdownLabels;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** 正文里有没闭合的围栏时补一个,免得它吞掉后面的内容。 */
function closeFences(text: string): string {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    const marker = FENCE.exec(line)?.[1];
    if (marker === undefined) continue;
    if (open === null) open = marker;
    else if (marker[0] === open[0] && marker.length >= open.length) open = null;
  }
  return open === null ? text : `${text}\n${open}`;
}

/** 待办清单写成任务列表;一项里的换行合成空格。 */
const checklistMarkdown = (entries: ReadonlyArray<PlanEntry>): string =>
  entries
    .map(
      (entry) =>
        `- [${entry.status === "completed" ? "x" : " "}] ${entry.content.replace(/\s+/g, " ").trim()}`,
    )
    .join("\n");

const body = (item: TurnItem, labels: ThreadMarkdownLabels): string =>
  [
    closeFences(item.text.trim()),
    ...(item.attachments ?? []).map((attachment) =>
      labels.attachment(attachment.name, isInlineImage(attachment)),
    ),
  ]
    .filter((part) => part !== "")
    .join("\n\n");

/**
 * 把对话导出成 Markdown:只留用户消息和 agent 的回复,加上 agent 交上来的计划和最后一份待办清单
 * (`- [x] …`;思考、其他工具调用、压缩、系统提示不导出)。
 * 正常结束的回合只留最后一条回复(和时间线收起后一致);被停止、失败的回合保留所有回复并注明。
 * 没有可导出的内容时返回 null。
 */
export function threadToMarkdown(input: ThreadMarkdownInput): string | null {
  const { labels } = input;
  const runById = new Map(input.runs.map((run) => [run.id, run]));
  const byRun = new Map<string, TurnItem[]>();
  for (const item of input.items) {
    const run = runById.get(item.runId);
    if (run !== undefined && isCompactRun(run)) continue;
    const list = byRun.get(item.runId);
    if (list === undefined) byRun.set(item.runId, [item]);
    else list.push(item);
  }

  const blocks: string[] = [];
  for (const [runId, items] of byRun) {
    const run = runById.get(runId);
    for (const item of items) {
      if (item.type !== "user_message") continue;
      const text = body(item, labels);
      if (text !== "") blocks.push(`## ${labels.user}\n\n${text}`);
    }
    const replies = items.filter(
      (item) => item.type === "assistant_message" && body(item, labels) !== "",
    );
    const shown = run?.status === "completed" ? replies.slice(-1) : replies;
    // 计划和待办清单是这一轮的交付物,排在回复前面;待办只留最后一份
    const proposed = items.flatMap((item) =>
      item.proposedPlan === undefined || item.proposedPlan.trim() === ""
        ? []
        : [closeFences(item.proposedPlan.trim())],
    );
    const checklist = items.findLast((item) => item.type === "plan")?.plan?.entries ?? [];
    const parts = [
      ...proposed,
      ...(checklist.length === 0 ? [] : [checklistMarkdown(checklist)]),
      ...shown.map((item) => body(item, labels)),
    ];
    if (run?.status === "interrupted") parts.push(`> ${labels.interrupted}`);
    else if (run?.status === "failed")
      parts.push(`> ${labels.failed}${run.error === null ? "" : `: ${run.error}`}`);
    if (parts.length > 0) blocks.push(`## ${labels.assistant}\n\n${parts.join("\n\n")}`);
  }
  if (blocks.length === 0) return null;

  const heading = `# ${input.title.replace(/\s+/g, " ").trim()}`;
  return (
    [heading, ...(input.subtitle === "" ? [] : [`> ${input.subtitle}`]), ...blocks].join("\n\n") +
    "\n"
  );
}

/** 导出文件名:去掉文件系统不允许的字符,太长截断,空了用兜底名。 */
export function exportFileName(title: string, fallback: string): string {
  const cleaned = title
    // oxlint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 80)
    .trim();
  return `${cleaned === "" ? fallback : cleaned}.md`;
}
