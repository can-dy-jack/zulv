type KeyLike = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** `send`:发给 shell 的字节;`clear`:清屏(清掉回滚并让 shell 重画提示符)。 */
export type ShellKeyAction = { readonly send: string } | { readonly clear: true };

/**
 * macOS 上终端里的行编辑快捷键:返回要做的事,null 是不管(交给 xterm 和全局快捷键)。vim 这类全屏程序(alternate screen)里一律不管,
 * 免得抢了它们自己的按键。其他平台 Ctrl+L 之类本来就能用,不做转换。纯函数,方便测试。
 */
export function shellKeySequence(
  event: KeyLike,
  context: { readonly mac: boolean; readonly alternateScreen: boolean },
): ShellKeyAction | null {
  if (!context.mac || context.alternateScreen || event.ctrlKey || event.shiftKey) return null;
  if (event.metaKey && !event.altKey) {
    if (event.key.toLowerCase() === "k") return { clear: true };
    if (event.key === "ArrowLeft") return { send: "\x01" }; // 行首
    if (event.key === "ArrowRight") return { send: "\x05" }; // 行尾
    if (event.key === "Backspace") return { send: "\x15" }; // 删到行首
    return null;
  }
  if (event.altKey && !event.metaKey) {
    if (event.key === "ArrowLeft") return { send: "\x1bb" }; // 往前一个词
    if (event.key === "ArrowRight") return { send: "\x1bf" }; // 往后一个词
  }
  return null;
}

/**
 * Windows / Linux 上终端里的复制粘贴(和 Windows Terminal、VS Code 一样):Ctrl+C 有选中的内容就复制、没有才是中断(^C),
 * Ctrl+V 粘贴(xterm 默认把它当 ^V 发给 shell),Ctrl+Shift+C / Ctrl+Shift+V 是复制 / 粘贴。
 * macOS 用 ⌘C / ⌘V,本来就能用,不管。返回 null 是不管。纯函数,方便测试。
 */
export function clipboardKey(
  event: KeyLike,
  context: { readonly mac: boolean; readonly hasSelection: boolean },
): "copy" | "paste" | null {
  if (context.mac || !event.ctrlKey || event.metaKey || event.altKey) return null;
  const key = event.key.toLowerCase();
  if (key === "c" && (event.shiftKey || context.hasSelection)) return "copy";
  if (key === "v") return "paste";
  return null;
}
