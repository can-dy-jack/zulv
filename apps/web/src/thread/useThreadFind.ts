import type { ThreadSearchResult } from "@zulv/contracts";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";
import { stepIndex } from "../ui/textFind.ts";
import { collectFindRanges } from "./findRanges.ts";
import { findSlots, type FindSlot } from "./findSlots.ts";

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

function paintHighlights(slots: ReadonlyArray<FindSlot>, active: Range | null) {
  if (!highlightsSupported()) return;
  CSS.highlights.set(
    HIGHLIGHT,
    new Highlight(
      ...slots.flatMap((slot) =>
        slot.range === null || slot.range === active ? [] : [slot.range],
      ),
    ),
  );
  if (active === null) CSS.highlights.delete(ACTIVE_HIGHLIGHT);
  else CSS.highlights.set(ACTIVE_HIGHLIGHT, new Highlight(active));
}

/** 长对话只挂着一段回合:没挂上的部分靠服务端查找,选中那里的命中时先让时间线把它挂上。 */
export interface RemoteFind {
  readonly search: (query: string) => Promise<ThreadSearchResult>;
  /** 把条目所在的 run 挂上(要的话先加载);挂上之后这里重新计数时再滚过去。 */
  readonly revealItem: (itemId: string, runId: string | null) => void;
  /** 挂着的条目的 ordinal(和服务端的命中排在一起)。 */
  readonly ordinalOf: (itemId: string) => number | undefined;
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
  /** 服务端查找;不给时只在挂着的内容里找。 */
  readonly remote?: RemoteFind | null;
}

/**
 * 对话内查找(照 Dispatch 的 useThreadFind):输入防抖后生效。挂着的内容在渲染出来的文字里数命中,
 * 用 CSS Custom Highlight 画出来(不改 DOM);没挂上的(长对话)用服务端在原文里数的命中占位,两路按时间线
 * 顺序合在一起(`findSlots`)。流式输出、挂上新回合时 DOM 一变就按帧重新计数,当前命中按
 * (条目, 条目里第几个) 认回来,不跟着跳;选中的命中还没挂上时,挂上之后再滚过去。
 */
export function useThreadFind({
  contentRef,
  scrollRef,
  reveal,
  onQuery,
  onActiveItem,
  remote = null,
}: ThreadFindOptions) {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [result, setResult] = useState({ count: 0, index: 0 });
  const [remoteResult, setRemoteResult] = useState<{
    readonly query: string;
    readonly result: ThreadSearchResult;
  } | null>(null);
  const slots = useRef<FindSlot[]>([]);
  const active = useRef<{ itemId: string; occurrence: number; index: number } | null>(null);
  // 选中了一个还没挂上的命中:等它挂上(重新计数时有了 Range)再滚过去
  const pendingReveal = useRef(false);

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

  const search = remote?.search;
  useEffect(() => {
    if (query === "" || search === undefined) return;
    let cancelled = false;
    search(query).then(
      (found) => {
        if (!cancelled) setRemoteResult({ query, result: found });
      },
      () => {},
    );
    return () => {
      cancelled = true;
    };
  }, [query, search]);
  const hits = remoteResult?.query === query ? remoteResult.result.hits : null;
  const truncated = remoteResult?.query === query && remoteResult.result.truncated;
  const pending = query !== "" && search !== undefined && hits === null;

  const select = useEffectEvent((index: number, scroll: boolean) => {
    const list = slots.current;
    const slot = list[index];
    active.current =
      slot === undefined ? null : { itemId: slot.itemId, occurrence: slot.occurrence, index };
    onActiveItem(slot?.itemId ?? null);
    setResult({ count: list.length, index: slot === undefined ? 0 : index });
    paintHighlights(list, slot?.range ?? null);
    if (!scroll || slot === undefined) return;
    if (slot.range !== null) {
      pendingReveal.current = false;
      reveal(slot.range);
    } else {
      pendingReveal.current = true;
      remote?.revealItem(slot.itemId, slot.runId);
    }
  });
  const revealRange = useEffectEvent((range: Range) => reveal(range));
  const build = useEffectEvent((content: HTMLElement) =>
    findSlots({
      dom: collectFindRanges(content, query, MAX_FIND_MATCHES),
      hits,
      ordinalOf: (itemId) => remote?.ordinalOf(itemId),
      mounted: (itemId) =>
        content.querySelector(`[data-find-item="${CSS.escape(itemId)}"]`) !== null,
      max: MAX_FIND_MATCHES,
    }),
  );

  const activeQuery = useRef("");
  useEffect(() => {
    const content = contentRef.current;
    if (activeQuery.current !== query) {
      activeQuery.current = query;
      active.current = null;
      pendingReveal.current = false;
    }
    if (content === null || query === "") {
      slots.current = [];
      select(0, false);
      return;
    }
    // 认回当前这一个;它刚挂上(之前选中时还没挂)就滚过去
    const reselect = (previous: NonNullable<typeof active.current>) => {
      const list = slots.current;
      const same = list.findIndex(
        (slot) => slot.itemId === previous.itemId && slot.occurrence === previous.occurrence,
      );
      const index = same === -1 ? Math.min(previous.index, Math.max(0, list.length - 1)) : same;
      select(index, false);
      const range = list[index]?.range ?? null;
      if (pendingReveal.current && same !== -1 && range !== null) {
        pendingReveal.current = false;
        revealRange(range);
      }
    };
    slots.current = build(content);
    const previous = active.current;
    if (previous !== null) reselect(previous);
    else if (slots.current.length > 0) {
      // 新的查找词:从当前看着的地方往下找第一个,都在上面就回到第一个
      const top = scrollRef.current?.getBoundingClientRect().top ?? 0;
      const lastMounted = Math.max(
        Number.NEGATIVE_INFINITY,
        ...slots.current.flatMap((slot) => (slot.range === null ? [] : [slot.ordinal])),
      );
      const below = slots.current.findIndex((slot) => {
        if (slot.range === null) return slot.ordinal > lastMounted;
        const rect = slot.range.getBoundingClientRect();
        return rect.height > 0 && rect.bottom > top;
      });
      select(Math.max(0, below), true);
    } else select(0, false);

    let frame: number | null = null;
    const recount = () => {
      frame = null;
      slots.current = build(content);
      const current = active.current;
      if (current === null) select(0, false);
      else reselect(current);
    };
    const observer = new MutationObserver(() => {
      frame ??= requestAnimationFrame(recount);
    });
    observer.observe(content, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [contentRef, scrollRef, query, hits]);

  useEffect(() => clearHighlights, []);

  const step = (delta: number) => {
    const total = slots.current.length;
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
    /** 命中太多,没数全。 */
    truncated: truncated || result.count >= MAX_FIND_MATCHES,
    /** 还在等服务端的结果(没挂上的部分还没数)。 */
    pending,
    next: () => step(1),
    previous: () => step(-1),
  };
}
