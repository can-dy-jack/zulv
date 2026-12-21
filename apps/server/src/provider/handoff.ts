import { isInlineImage, type Attachment, type TurnItem } from "@zulv/contracts";

/** 交给新会话的对话记录上限(字符);超出时保留最近的,较早的只注明省略了几条。 */
export const HANDOFF_BUDGET = 60_000;

const ROLE: Partial<Record<TurnItem["type"], string>> = {
  user_message: "User",
  assistant_message: "Assistant",
};

/** 最近一次已完成、有摘要的压缩(不算 `runId` 这个回合的);之前的对话由它的摘要代替。 */
export function latestCompactionIndex(items: ReadonlyArray<TurnItem>, runId?: string): number {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!;
    if (
      item.type === "compaction" &&
      item.status === "completed" &&
      item.runId !== runId &&
      item.text.trim() !== ""
    )
      return index;
  }
  return -1;
}

/**
 * 新开的会话不记得此前的对话(换了 Provider,或旧会话接不回来)时,把此前的对话整理成一段上下文
 * (context handoff,随这个回合的消息一起发)。只带用户和 agent 说的话,
 * 不带工具调用和系统提示;`runId` 是当前回合,它自己的条目不算。没有可交接的就返回 null。
 * `kind`:`full` 是整段重放(会话接不回);`delta` 是接回了原会话,`items` 只含它错过的回合。
 * 压缩过的对话:最近一次压缩的摘要代替它之前的部分,之后的照常。
 * `filePath`:文件类附件的绝对路径(写进交接文字让 agent 自己读);取不到就只写名字。
 */
export function renderHandoff(
  items: ReadonlyArray<TurnItem>,
  runId: string,
  budget = HANDOFF_BUDGET,
  kind: "full" | "delta" = "full",
  imagesAttached = 0,
  filePath: (attachment: Attachment) => string | null = () => null,
): string | null {
  const boundary = latestCompactionIndex(items, runId);
  const summary = boundary < 0 ? null : items[boundary]!.text.trim();
  const messages = items.slice(boundary + 1).flatMap((item) => {
    const role = ROLE[item.type];
    // 带附件的消息在文字后面注明:图片写名字(图片本身随这条消息附上,或这个 agent 收不了),文件写路径
    const text = [
      item.text.trim(),
      ...(item.attachments ?? []).map((attachment) =>
        isInlineImage(attachment)
          ? `[image: ${attachment.name}]`
          : `[file: ${filePath(attachment) ?? attachment.name}]`,
      ),
    ]
      .filter(Boolean)
      .join(" ");
    return role === undefined || item.runId === runId || text === "" ? [] : [`${role}: ${text}`];
  });
  if (messages.length === 0 && summary === null) return null;
  const kept: string[] = [];
  // 摘要总是带上(太长就截断),剩下的预算给它之后的对话
  const head =
    summary === null
      ? null
      : `Summary of the earlier conversation:\n${summary.length > budget / 2 ? `${summary.slice(0, budget / 2)}…` : summary}`;
  let used = head?.length ?? 0;
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!;
    if (used + message.length > budget && kept.length > 0) break;
    kept.unshift(message.length > budget ? `${message.slice(0, budget)}…` : message);
    used += message.length;
  }
  const omitted = messages.length - kept.length;
  const intro =
    kind === "delta"
      ? "Context handoff: since your last turn in this conversation, it continued in another session (a different provider). This is what you missed; the earlier turns are already in your own history. Continue from it."
      : "Context handoff: earlier turns of this conversation ran in another session (a different provider, or a session that could not be resumed). This is the conversation so far; continue from it.";
  return [
    intro,
    ...(imagesAttached > 0
      ? [
          `(The ${imagesAttached} most recent image${imagesAttached === 1 ? "" : "s"} from this conversation ${imagesAttached === 1 ? "is" : "are"} attached to this message, oldest first.)`,
        ]
      : []),
    ...(omitted > 0 ? [`(${omitted} earlier messages omitted.)`] : []),
    "",
    [...(head === null ? [] : [head]), ...kept].join("\n\n"),
  ].join("\n");
}

/**
 * 兜底压缩:让 agent 在自己的会话里写一份接着干活用的摘要。回复整个当作摘要存下,
 * 之后会话重开,摘要随交接带给新会话。
 */
export function compactPrompt(instructions: string | undefined): string {
  return [
    "Context compaction: this conversation is getting long and will continue in a fresh session that only sees your summary.",
    "Write that summary now. Do not call tools and do not continue the task. Include:",
    "- the user's goal and any requirements or preferences they stated;",
    "- what has been done so far, and the decisions made (with reasons);",
    "- files that were read or changed, and anything important about them;",
    "- open problems, errors, and the next steps.",
    "Be specific (names, paths, commands) and concise. Reply with the summary only, in Markdown.",
    ...(instructions?.trim()
      ? ["", `Also follow these instructions from the user: ${instructions.trim()}`]
      : []),
  ].join("\n");
}

/** 带上交接上下文的 prompt:上下文在前,用户这次的消息在后。 */
export const withHandoff = (context: string, userText: string): string =>
  `${context}\n\nUser message:\n${userText}`;
