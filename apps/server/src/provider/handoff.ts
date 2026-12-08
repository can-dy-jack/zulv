import type { TurnItem } from "@zulv/contracts";

/** 交给新会话的对话记录上限(字符);超出时保留最近的,较早的只注明省略了几条。 */
export const HANDOFF_BUDGET = 60_000;

const ROLE: Partial<Record<TurnItem["type"], string>> = {
  user_message: "User",
  assistant_message: "Assistant",
};

/**
 * 新开的会话不记得此前的对话(换了 Provider,或旧会话接不回来)时,把此前的对话整理成一段上下文
 * (context handoff,和 Dispatch 一样随这个回合的消息一起发)。只带用户和 agent 说的话,
 * 不带工具调用和系统提示;`runId` 是当前回合,它自己的条目不算。没有可交接的就返回 null。
 * `kind`:`full` 是整段重放(会话接不回);`delta` 是接回了原会话,`items` 只含它错过的回合。
 */
export function renderHandoff(
  items: ReadonlyArray<TurnItem>,
  runId: string,
  budget = HANDOFF_BUDGET,
  kind: "full" | "delta" = "full",
  imagesAttached = 0,
): string | null {
  const messages = items.flatMap((item) => {
    const role = ROLE[item.type];
    // 带图片的消息在文字后面注明图片的名字(图片本身随这条消息附上,或这个 agent 收不了)
    const text = [
      item.text.trim(),
      ...(item.attachments ?? []).map((attachment) => `[image: ${attachment.name}]`),
    ]
      .filter(Boolean)
      .join(" ");
    return role === undefined || item.runId === runId || text === "" ? [] : [`${role}: ${text}`];
  });
  if (messages.length === 0) return null;
  const kept: string[] = [];
  let used = 0;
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
    kept.join("\n\n"),
  ].join("\n");
}

/** 带上交接上下文的 prompt:上下文在前,用户这次的消息在后。 */
export const withHandoff = (context: string, userText: string): string =>
  `${context}\n\nUser message:\n${userText}`;
