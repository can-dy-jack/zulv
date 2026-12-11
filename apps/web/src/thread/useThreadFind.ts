import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { stepIndex } from "../ui/textFind.ts";
import { collectFindRanges, type FindRange } from "./findRanges.ts";

/** 最多数这么多个命中(再多显示 "1000+"):每次 DOM 变化都要重走一遍,Blink 也会重算全部高亮。 */
export const MAX_FIND_MATCHES = 1000;
const DEBOUNCE_MS = 120;
const HIGHLIGHT = "zulv-find";
const ACTIVE_HIGHLIGHT = "zulv-find-active";

const highlightsSupported = () =>
  typeof CSS !== "undefined" && "highlights" in CSS && typeof Highlight !== "undefined";

function clearHighlights() {
  if (!highlightsSupported()) return;
  CSS.highlights.delete(HIGHLIGHT);
  CSS.highlights.delete(ACTIVE_HIGHLIGHT);
}

function paintHighlights(matches: ReadonlyArray<FindRange>, active: Range | undefined) {
  if (!highlightsSupported()) return;
  CSS.highlights.set(
    HIGHLIGHT,
    new Highlight(...matches.flatMap((match) => (match.range === active ? [] : [match.range]))),
  );
  if (active === undefined) CSS.highlights.delete(ACTIVE_HIGHLIGHT);
  else CSS.highlights.set(ACTIVE_HIGHLIGHT, new Highlight(active));
}

interface ThreadFindOptions {
  /** 时间线的内容列:在这里找带 data-find-text 的文本块,并盯着它的变化重新计数。 */
  readonly contentRef: RefObject<HTMLElement | null>;
  /** 时间线的滚动区:换查找词时从它的可见区域往下挑第一个命中。 */
  readonly scrollRef: RefObject<HTMLElement | null>;
  /** 把当前命中滚进可见区域(已经看得见就不动)。 */
  readonly reveal: (range: Range) => void;
  /** 生效的查找词变了(防抖后);时间线据此展开含命中的收起内容。 */
  readonly onQuery: (query: string) => void;
  /** 当前命中所在的条目;关闭查找时它所在的回合保持展开。 */
  readonly onActiveItem: (itemId: string | null) => void;
}

/**
 * 对话内查找(照 Dispatch 的 useThreadFind,但全在客户端):输入防抖后生效,在渲染出来的文字里数命中,
 * 用 CSS Custom Highlight 画出来(不改 DOM);流式输出时 DOM 一变就按帧重新计数,当前命中按
 * (条目, 条目里第几个) 认回来,不跟着跳。
 */
export function useThreadFind({
  contentRef,
  scrollRef,
  reveal,
  onQuery,
  onActiveItem,
}: ThreadFindOptions) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState({ count: 0, index: 0 });
  const matches = useRef<FindRange[]>([]);
  const active = useRef<{ itemId: string; occurrence: number; index: number } | null>(null);

  const apply = useEffectEvent((value: string) => {
    const next = value.trim() === "" ? "" : value;
    setQuery(next);
    onQuery(next);
  });
  useEffect(() => {
    const next = input.trim() === "" ? "" : input;
    if (next === query) return;
    const timer = setTimeout(() => apply(input), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [input, query]);

  const select = useEffectEvent((index: number, scroll: boolean) => {
    const list = matches.current;
    const match = list[index];
    active.current =
      match === undefined ? null : { itemId: match.itemId, occurrence: match.occurrence, index };
    onActiveItem(match?.itemId ?? null);
    setResult({ count: list.length, index: match === undefined ? 0 : index });
    paintHighlights(list, match?.range);
    if (scroll && match !== undefined) reveal(match.range);
  });

  useEffect(() => {
    const content = contentRef.current;
    matches.current = [];
    active.current = null;
    if (content === null || query === "") {
      select(0, false);
      return;
    }
    matches.current = collectFindRanges(content, query, MAX_FIND_MATCHES);
    // 从当前看着的地方往下找第一个,都在上面就回到第一个
    const top = scrollRef.current?.getBoundingClientRect().top ?? 0;
    const below = matches.current.findIndex((match) => {
      const rect = match.range.getBoundingClientRect();
      return rect.height > 0 && rect.bottom > top;
    });
    select(Math.max(0, below), true);

    let frame: number | null = null;
    const recount = () => {
      frame = null;
      matches.current = collectFindRanges(content, query, MAX_FIND_MATCHES);
      const previous = active.current;
      const same =
        previous === null
          ? -1
          : matches.current.findIndex(
              (match) =>
                match.itemId === previous.itemId && match.occurrence === previous.occurrence,
            );
      const fallback = Math.min(previous?.index ?? 0, Math.max(0, matches.current.length - 1));
      select(same === -1 ? fallback : same, false);
    };
    const observer = new MutationObserver(() => {
      frame ??= requestAnimationFrame(recount);
    });
    observer.observe(content, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [contentRef, scrollRef, query]);

  useEffect(() => clearHighlights, []);

  const step = (delta: number) => {
    const total = matches.current.length;
    if (total === 0) return;
    select(stepIndex(active.current?.index ?? 0, total, delta), true);
  };
  /** 立刻生效(不等防抖):预填选中文字时用。 */
  const fill = (value: string) => {
    setInput(value);
    apply(value);
  };

  return {
    input,
    setInput,
    fill,
    /** 生效中的查找词(防抖后)。 */
    query,
    count: result.count,
    index: result.index,
    next: () => step(1),
    previous: () => step(-1),
  };
}
