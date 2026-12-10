import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef } from "react";
import { monoFamily, toXtermTheme } from "../panels/terminalTheme.ts";
import { terminalFontSize, useFonts, useTheme } from "../theme/index.ts";
import styles from "./AuthTerminal.module.css";

interface AuthTerminalProps {
  /** 服务端给的最近输出(尾部)和它末尾对应的已产生字符总数。 */
  readonly output: string;
  readonly outputOffset: number;
  readonly onInput: (data: string) => void;
  readonly onResize: (cols: number, rows: number) => void;
}

/**
 * Provider 登录用的终端(服务端 pty 的镜像)。服务端每次给的是输出尾部和偏移,
 * 这里只把没写过的部分写进去;键盘输入和大小变化交给调用方送回服务端。
 */
export default function AuthTerminal({
  output,
  outputOffset,
  onInput,
  onResize,
}: AuthTerminalProps) {
  const container = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const written = useRef(0);
  const palette = useTheme().resolved.terminal;
  const fonts = useFonts();
  const codeFont = fonts.code;
  const fontSize = terminalFontSize(12, fonts);
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const handlers = useRef({ onInput, onResize });
  handlers.current = { onInput, onResize };
  const paletteRef = useRef(palette);
  paletteRef.current = palette;

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: monoFamily(),
      fontSize: fontSizeRef.current,
      rows: 14,
      scrollback: 1000,
      theme: toXtermTheme(paletteRef.current),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(element);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;
    written.current = 0;
    const observer = new ResizeObserver(() => fit.fit());
    observer.observe(element);
    const input = term.onData((data) => handlers.current.onInput(data));
    const resize = term.onResize(({ cols, rows }) => handlers.current.onResize(cols, rows));
    handlers.current.onResize(term.cols, term.rows);
    term.focus();
    return () => {
      observer.disconnect();
      input.dispose();
      resize.dispose();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, []);

  useEffect(() => {
    const term = termRef.current;
    if (term === null) return;
    const fresh = outputOffset - written.current;
    if (fresh <= 0) return;
    term.write(fresh >= output.length ? output : output.slice(output.length - fresh));
    written.current = outputOffset;
  }, [output, outputOffset]);

  useEffect(() => {
    if (termRef.current !== null) termRef.current.options.theme = toXtermTheme(palette);
  }, [palette]);

  useEffect(() => {
    if (termRef.current === null) return;
    termRef.current.options.fontFamily = monoFamily();
    termRef.current.options.fontSize = fontSize;
    fitRef.current?.fit();
  }, [codeFont, fontSize]);

  return <div ref={container} className={styles.root} data-auth-terminal />;
}
