import { attachTerminal, type TerminalSession } from "@zulv/client-runtime/terminalSession";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { connection } from "./runtime.ts";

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
  const container = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<TerminalSession | null>(null);
  const [state, setState] = useState<State>({ kind: "starting" });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    let disposed = false;
    setState({ kind: "starting" });
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
      fontSize: 13,
      scrollback: 5000,
    });
    const fit = new FitAddon();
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
          if (status === "failed") setState({ kind: "failed", message: error ?? "终端已不存在" });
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
          message: error instanceof Error ? error.message : String(error),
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
    };
  }, [threadId, attempt]);

  return (
    <section className="terminal-panel">
      <header>
        <span>
          终端
          {state.kind === "exited" && `(已退出,退出码 ${state.exitCode ?? "?"})`}
          {state.kind === "failed" && `(${state.message})`}
        </span>
        <span className="terminal-actions">
          {(state.kind === "exited" || state.kind === "failed") && (
            <button type="button" onClick={() => setAttempt((n) => n + 1)}>
              重新打开
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              const session = sessionRef.current;
              if (session !== null) void session.kill().then(() => setAttempt((n) => n + 1));
            }}
            disabled={state.kind !== "running"}
          >
            结束终端
          </button>
        </span>
      </header>
      <div className="terminal-body" ref={container} />
    </section>
  );
}
