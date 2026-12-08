/**
 * 输入框里打 `/compact`(可以接保留说明)= 压缩上下文,不当作消息发出去。
 * 返回说明(可能为空串);不是这条命令就是 null。
 */
export function parseCompactCommand(text: string): string | null {
  const match = /^\/compact(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match === null ? null : (match[1] ?? "").trim();
}
