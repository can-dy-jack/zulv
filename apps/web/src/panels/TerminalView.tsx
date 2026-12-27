import { attachTerminal, type TerminalSession } from "@zulv/client-runtime/terminalSession";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { RotateCcw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useBrowserLinkOpener } from "../browser/browserLinks.ts";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { insertIntoComposer } from "../composer/composerInsert.ts";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { terminalFontSize, useFonts, useTheme } from "../theme/index.ts";
import { Button } from "../ui/Button.tsx";
import { ContextMenu } from "../ui/ContextMenu.tsx";
import { clipboardKey, shellKeySequence } from "./terminalKeys.ts";
import { monoFamily, toXtermTheme } from "./terminalTheme.ts";
import styles from "./TerminalView.module.css";

type State =
  | { readonly kind: "starting" }
  | { readonly kind: "running" }
  | { readonly kind: "failed"; readonly message: string };

interface TerminalViewProps {
  readonly threadId: string;
  readonly terminalId: string;
  /** 显示名("终端 2"):"添加到对话"时注明来源。 */
  readonly title: string;
  /** 这一格是当前格:挂上后拿焦点。 */
  readonly active: boolean;
  readonly onFocus: () => void;
  /** 前台进程变了(正在跑的命令名;shell 自己在前台时为 null)。 */
  readonly onLabel: (label: string | null) => void;
  /** 进程退出了(用户敲了 exit 等):这一格随之关掉。 */
  readonly onExit: () => void;
  /** 终端里按 ⌘D / ⌘⇧D(macOS):左右 / 上下分屏。 */
  readonly onSplit: (direction: "horizontal" | "vertical") => void;
}

/**
 * 一个终端(服务端的 pty)的一格。标签页切走、收起面板、刷新页面都只是断开显示,
 * 进程继续在服务端跑,下次挂上时接回并还原屏幕;关掉标签页/这一格才会结束它。
 * 另有:可点的链接、右键菜单(复制、粘贴、全选、回到底部、添加到对话)、
 * macOS 的行编辑快捷键(⌘K 清屏、⌥←/→ 按词、⌘←/→ 行首行尾、⌘⌫ 删到行首)。
 */
export default function TerminalView({
  threadId,
  terminalId,
  title,
  active,
  onFocus,
  onLabel,
  onExit,
  onSplit,
}: TerminalViewProps) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const openInBrowser = useBrowserLinkOpener();
  const sessionRef = useRef<TerminalSession | null>(null);
  const [state, setState] = useState<State>({ kind: "starting" });
  const [attempt, setAttempt] = useState(0);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const fonts = useFonts();
  const codeFont = fonts.code;
  // 默认档 13px,随 设置 → 外观 的界面字号和代码字号变
  const fontSize = terminalFontSize(13, fonts);
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const terminalPalette = useTheme().resolved.terminal;
  const paletteRef = useRef(terminalPalette);
  paletteRef.current = terminalPalette;
  const callbacks = useRef({ onLabel, onExit, onSplit, active });
  callbacks.current = { onLabel, onExit, onSplit, active };

  useEffect(() => {
    if (termRef.current !== null) termRef.current.options.theme = toXtermTheme(terminalPalette);
  }, [terminalPalette]);
  useEffect(() => {
    if (termRef.current === null) return;
    termRef.current.options.fontFamily = monoFamily();
    termRef.current.options.fontSize = fontSize;
    fitRef.current?.fit();
  }, [codeFont, fontSize]);
  useEffect(() => {
    if (active) termRef.current?.focus();
  }, [active]);

  useEffect(() => {
    const element = container.current;
    if (element === null) return;
    let disposed = false;
    setState({ kind: "starting" });
    const mac = isMacPlatform();
    const term = new Terminal({
      cursorBlink: true,
      fontFamily: monoFamily(),
      fontSize: fontSizeRef.current,
      scrollback: 5000,
      theme: toXtermTheme(paletteRef.current),
      macOptionClickForcesSelection: true,
    });
    termRef.current = term;
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    // 网址可以直接点开:本机/局域网地址在内置浏览器(桌面版),其余由壳交给系统浏览器
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        if (!openInBrowser(uri, event)) window.open(uri, "_blank", "noopener,noreferrer");
      }),
    );
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown") return true;
      if (
        mac &&
        event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        event.key.toLowerCase() === "d"
      ) {
        event.preventDefault();
        callbacks.current.onSplit(event.shiftKey ? "vertical" : "horizontal");
        return false;
      }
      // Windows / Linux 的复制粘贴:交给浏览器默认的复制粘贴,xterm 接住 copy / paste 事件。
      // Ctrl+Shift+C 浏览器没有默认动作,自己把选中的内容写进剪贴板
      const clipboard = clipboardKey(event, { mac, hasSelection: term.hasSelection() });
      if (clipboard !== null) {
        if (clipboard === "copy" && event.shiftKey) {
          event.preventDefault();
          if (term.hasSelection())
            void navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
        }
        return false;
      }
      const action = shellKeySequence(event, {
        mac,
        alternateScreen: term.buffer.active.type === "alternate",
      });
      if (action === null) return true;
      // 拦下来:⌘K 不能再打开命令面板
      event.preventDefault();
      if ("clear" in action) {
        term.clear();
        sessionRef.current?.input("\x0c");
      } else sessionRef.current?.input(action.send);
      return false;
    });
    term.open(element);
    fit.fit();
    // 挂载这一帧分栏的尺寸可能还没写进去、字体也可能还没加载完:补一次,别让列数停在默认的 80
    const refit = () => {
      if (!disposed && element.clientWidth > 0) fit.fit();
    };
    const frame = requestAnimationFrame(refit);
    void document.fonts.ready.then(refit);
    const observer = new ResizeObserver(refit);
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
        onActivity: (label) => callbacks.current.onLabel(label),
        onExit: () => {
          if (!disposed) callbacks.current.onExit();
        },
        onStatus: (status, error) => {
          if (status === "failed") setState({ kind: "failed", message: error ?? "" });
        },
      },
      terminalId,
    ).then(
      ({ session, info }) => {
        if (disposed) return session.detach();
        sessionRef.current = session;
        callbacks.current.onLabel(info.label);
        setState((current) => (current.kind === "starting" ? { kind: "running" } : current));
        // 打开时的大小以实际布局为准
        session.resize(term.cols, term.rows);
        if (callbacks.current.active) term.focus();
      },
      (error: unknown) => !disposed && setState({ kind: "failed", message: errorText(error) }),
    );
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      resizeSub.dispose();
      inputSub.dispose();
      sessionRef.current?.detach();
      sessionRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [threadId, terminalId, attempt]);

  const menuItems = () => {
    const term = termRef.current;
    const selection = term?.getSelection() ?? "";
    const writable = sessionRef.current !== null;
    return [
      {
        label: t("terminal.menu.addToChat"),
        disabled: selection === "",
        onSelect: () => insertIntoComposer(`${title}:\n\n\`\`\`\n${selection.trimEnd()}\n\`\`\``),
      },
      {
        label: t("terminal.menu.copy"),
        disabled: selection === "",
        separatorBefore: true,
        onSelect: () => void navigator.clipboard?.writeText(selection),
      },
      {
        label: t("terminal.menu.paste"),
        disabled: !writable,
        onSelect: () =>
          void navigator.clipboard
            ?.readText()
            .then((text) => text !== "" && termRef.current?.paste(text))
            .catch(() => {}),
      },
      {
        label: t("terminal.menu.selectAll"),
        onSelect: () => termRef.current?.selectAll(),
      },
      {
        label: t("terminal.menu.jumpToLatest"),
        separatorBefore: true,
        onSelect: () => termRef.current?.scrollToBottom(),
      },
    ];
  };

  return (
    <div
      className={styles.root}
      style={{ backgroundColor: terminalPalette.background }}
      data-active={active || undefined}
      onPointerDown={onFocus}
      onFocus={onFocus}
    >
      <ContextMenu items={menuItems}>
        <div className={styles.body} ref={container} />
      </ContextMenu>
      {state.kind === "failed" && (
        <div className={styles.failed}>
          <span>{state.message === "" ? t("terminal.gone") : state.message}</span>
          <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            <RotateCcw size={14} strokeWidth={1.75} aria-hidden />
            {t("terminal.reopen")}
          </Button>
        </div>
      )}
    </div>
  );
}
