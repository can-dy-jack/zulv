/**
 * 输入框里打 `/plan` = 计划模式:只有它就是开关;`/plan 说明` = 开启计划并把说明作为消息发出去。
 * 返回说明(只有命令时是空串);不是这条命令就是 null。
 */
export function parsePlanCommand(text: string): string | null {
  const match = /^\/plan(?:\s+([\s\S]*))?$/i.exec(text.trim());
  return match === null ? null : (match[1] ?? "").trim();
}
