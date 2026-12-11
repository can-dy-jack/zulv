import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./ThreadFindBar.module.css";
import { MAX_FIND_MATCHES, useThreadFind, type RemoteFind } from "./useThreadFind.ts";

// 打开时时间线里选中了一小段文字(单行、不太长):直接拿来当查找词
const MAX_PREFILL_CHARS = 200;

function selectedTextIn(container: HTMLElement | null): string | null {
  const selection = window.getSelection();
  if (container === null || selection === null || selection.isCollapsed) return null;
  if (selection.anchorNode === null || !container.contains(selection.anchorNode)) return null;
  const text = selection.toString().trim();
  return text === "" || text.length > MAX_PREFILL_CHARS || /[\r\n]/.test(text) ? null : text;
}

interface ThreadFindBarProps {
  /** 每次 ⌘F(栏已经开着也算)加一:重新聚焦并全选。 */
  readonly focusRequest: number;
  readonly onClose: () => void;
  readonly contentRef: RefObject<HTMLElement | null>;
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly reveal: (range: Range) => void;
  readonly onQuery: (query: string) => void;
  readonly onActiveItem: (itemId: string | null) => void;
  /** 服务端查找(长对话里没挂上的部分);不给时只在挂着的内容里找。 */
  readonly remote?: RemoteFind | null;
}

/** 对话内查找栏(照 Dispatch 的 ThreadFindBar):浮在时间线右上角,只在打开时挂载,卸载时清掉高亮。 */
export function ThreadFindBar({
  focusRequest,
  onClose,
  contentRef,
  scrollRef,
  reveal,
  onQuery,
  onActiveItem,
  remote = null,
}: ThreadFindBarProps) {
  const { t } = useTranslation();
  const find = useThreadFind({
    contentRef,
    scrollRef,
    reveal,
    onQuery,
    onActiveItem,
    remote,
  });
  const inputRef = useRef<HTMLInputElement>(null);
  // 关闭后把焦点还给打开前的地方
  const returnFocus = useRef<Element | null>(null);
  const fill = useRef(find.fill);
  fill.current = find.fill;
  useLayoutEffect(() => {
    returnFocus.current ??= document.activeElement;
    const selected = selectedTextIn(contentRef.current);
    if (selected !== null) fill.current(selected);
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusRequest, contentRef]);
  // 关闭时焦点还在栏里(Esc、关闭按钮)才还回去;点右上角按钮关的,焦点留在按钮上
  const rootRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      const target = returnFocus.current;
      if (
        root?.contains(document.activeElement) &&
        target instanceof HTMLElement &&
        target.isConnected
      )
        target.focus();
    };
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) find.previous();
      else find.next();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  const searching = find.query !== "";
  const total = find.truncated ? t("threadFind.tooMany", { max: MAX_FIND_MATCHES }) : find.count;
  const label = !searching
    ? ""
    : find.count === 0
      ? find.pending
        ? t("threadFind.searching")
        : t("threadFind.noResults")
      : t("threadFind.count", { current: find.index + 1, total });
  const disabled = find.count === 0;
  return (
    <div
      ref={rootRef}
      className={`${styles.root} no-drag`}
      role="search"
      aria-label={t("threadFind.placeholder")}
      data-find-bar
    >
      <Search size={14} strokeWidth={1.75} className={styles.icon} aria-hidden />
      <input
        ref={inputRef}
        type="text"
        className={styles.input}
        value={find.input}
        placeholder={t("threadFind.placeholder")}
        aria-label={t("threadFind.placeholder")}
        maxLength={MAX_PREFILL_CHARS}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => find.setInput(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <span
        className={styles.count}
        data-empty={searching && find.count === 0 && !find.pending ? "" : undefined}
        aria-live="polite"
      >
        {label}
      </span>
      <Button
        variant="ghost"
        size="xs"
        icon
        aria-label={t("threadFind.previous")}
        title={`${t("threadFind.previous")} (⇧↵)`}
        disabled={disabled}
        onClick={find.previous}
      >
        <ChevronUp size={14} strokeWidth={1.75} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="xs"
        icon
        aria-label={t("threadFind.next")}
        title={`${t("threadFind.next")} (↵)`}
        disabled={disabled}
        onClick={find.next}
      >
        <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="xs"
        icon
        aria-label={t("threadFind.close")}
        title={`${t("threadFind.close")} (Esc)`}
        onClick={onClose}
      >
        <X size={14} strokeWidth={1.75} aria-hidden />
      </Button>
    </div>
  );
}
