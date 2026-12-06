import { attachTerminal, type TerminalSession } from "@zulv/client-runtime/terminalSession";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { RotateCcw, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "./i18n/index.ts";
import { errorText } from "./i18n/messages.ts";
import { connection } from "./runtime.ts";
import styles from "./TerminalPanel.module.css";
import { Button } from "./ui/Button.tsx";
import { useFonts, useTheme, type TerminalPalette } from "./theme/index.ts";

const monoFamily = () => getComputedStyle(document.documentElement).getPropertyValue("--font-mono");

const toXtermTheme = (palette: TerminalPalette) => ({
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

type State =
  | { readonly kind: "starting" }
  | { readonly kind: "running" }
  | { readonly kind: "exited"; readonly exitCode: number | null }
  | { readonly kind: "failed"; readonly message: string };

/**
 * 线程的终端(服务端的 pty)。关闭面板或刷新页面只是断开显示,终端继续在服务端运行,
 * 下次打开会接回并还原屏幕;"结束终端"才会杀掉进程。
 */
export default function TerminalPanel({ threadId }: { readonly threadId: string }) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<TerminalSession | null>(null);
  const [state, setState] = useState<State>({ kind: "starting" });
  const [attempt, setAttempt] = useState(0);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const codeFont = useFonts().code;
  const terminalPalette = useTheme().resolved.terminal;
  const paletteRef = useRef(terminalPalette);
  paletteRef.current = terminalPalette;

  useEffect(() => {
    if (termRef.current !== null) termRef.current.options.theme = toXtermTheme(terminalPalette);
  }, [terminalPalette]);

  useEffect(() => {
    if (termRef.current === null) return;
    termRef.current.options.fontFamily = monoFamily();
    fitRef.current?.fit();
  }, [codeFont]);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    let disposed = false;
    setState({ kind: "starting" });
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: monoFamily(),
      fontSize: 13,
      scrollback: 5000,
      theme: toXtermTheme(paletteRef.current),
    });
    termRef.current = term;
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.open(element);
    fit.fit();

    const observer = new ResizeObserver(() => {
      if (!disposed) fit.fit();
    });
    observer.observe(element);
    const resizeSub = term.onResize(({ cols, rows }) => sessionRef.current?.resize(cols, rows));
    const inputSub = term.onData((data) => sessionRef.current?.input(data));

    attachTerminal(
      connection,
      threadId,
      { cols: term.cols, rows: term.rows },
      {
        onReset: (data) => {
          term.reset();
          term.write(data);
        },
        onData: (data) => term.write(data),
        onExit: ({ exitCode }) => setState({ kind: "exited", exitCode }),
        onStatus: (status, error) => {
          if (status === "failed") setState({ kind: "failed", message: error ?? "" });
        },
      },
    ).then(
      ({ session }) => {
        if (disposed) return session.detach();
        sessionRef.current = session;
        setState((current) => (current.kind === "starting" ? { kind: "running" } : current));
        // 打开时的大小以实际布局为准
        session.resize(term.cols, term.rows);
        term.focus();
      },
      (error: unknown) =>
        !disposed &&
        setState({
          kind: "failed",
          message: errorText(error),
        }),
    );

    return () => {
      disposed = true;
      observer.disconnect();
      resizeSub.dispose();
      inputSub.dispose();
      sessionRef.current?.detach();
      sessionRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [threadId, attempt]);

  return (
    <section className={styles.root}>
      <header className={styles.header}>
        <span className={styles.title}>
          <SquareTerminal size={14} strokeWidth={1.75} aria-hidden />
          {t("terminal.title")}
          {state.kind === "exited" && (
            <span className={styles.state}>
              {t("terminal.exited", { code: state.exitCode ?? "?" })}
            </span>
          )}
          {state.kind === "failed" && (
            <span className={styles.state}>
              {state.message === "" ? t("terminal.gone") : state.message}
            </span>
          )}
        </span>
        <span className={styles.actions}>
          {(state.kind === "exited" || state.kind === "failed") && (
            <Button
              variant="ghost"
              size="sm"
              icon
              aria-label={t("terminal.reopen")}
              title={t("terminal.reopen")}
              onClick={() => setAttempt((n) => n + 1)}
            >
              <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={t("terminal.kill")}
            title={t("terminal.killTitle")}
            onClick={() => {
              const session = sessionRef.current;
              if (session !== null) void session.kill().then(() => setAttempt((n) => n + 1));
            }}
            disabled={state.kind !== "running"}
          >
            <X size={14} strokeWidth={1.75} aria-hidden />
          </Button>
        </span>
      </header>
      <div className={styles.body} ref={container} />
    </section>
  );
}
