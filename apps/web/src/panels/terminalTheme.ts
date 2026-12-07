import type { TerminalPalette } from "../theme/index.ts";

/** xterm 要具体的字体和颜色(不读 CSS 变量):字体从根元素的 `--font-mono` 取,配色用主题携带的终端调色板。 */
export const monoFamily = () =>
  getComputedStyle(document.documentElement).getPropertyValue("--font-mono");

export const toXtermTheme = (palette: TerminalPalette) => ({
  background: palette.background,
  foreground: palette.foreground,
  cursor: palette.cursor,
  cursorAccent: palette.background,
  selectionBackground: palette.selection,
  black: palette.ansi[0],
  red: palette.ansi[1],
  green: palette.ansi[2],
  yellow: palette.ansi[3],
  blue: palette.ansi[4],
  magenta: palette.ansi[5],
  cyan: palette.ansi[6],
  white: palette.ansi[7],
  brightBlack: palette.ansi[8],
  brightRed: palette.ansi[9],
  brightGreen: palette.ansi[10],
  brightYellow: palette.ansi[11],
  brightBlue: palette.ansi[12],
  brightMagenta: palette.ansi[13],
  brightCyan: palette.ansi[14],
  brightWhite: palette.ansi[15],
});
