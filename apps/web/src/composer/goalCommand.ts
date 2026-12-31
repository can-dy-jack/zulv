/**
 * 输入框开着"目标"时发出去的文字:补上 `/goal `。用户自己打的命令原样发(`/usr/bin` 这样的路径不算命令);
 * `isGoal`:发出去的是一个目标,开关用完就关。
 */
export function goalMessage(text: string): { readonly text: string; readonly isGoal: boolean } {
  if (/^\/goal(\s|$)/i.test(text)) return { text, isGoal: true };
  if (/^\/[a-z][\w:-]*(\s|$)/i.test(text)) return { text, isGoal: false };
  return { text: `/goal ${text}`, isGoal: true };
}
