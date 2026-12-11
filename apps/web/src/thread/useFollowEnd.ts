import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

// 离底部不超过这个距离就算"在底部"(小数 scrollTop 的误差)
const END_PX = 4;
// 跳转时目标离视口顶部留的空(滚动区顶部有 14px 渐隐)
const JUMP_MARGIN_PX = 16;
const UP_KEYS = new Set(["PageUp", "Home", "ArrowUp"]);
const DOWN_KEYS = new Set(["PageDown", "End", "ArrowDown"]);

export type Navigation =
  | { readonly source: "wheel"; readonly direction: "up" | "down" }
  | { readonly source: "key"; readonly direction: "up" | "down" }
  | { readonly source: "touch" }
  | { readonly source: "scrollbar" };

/**
 * 用户的一次导航是否该放开跟随(照 Dispatch):只认用户的输入,从不由 scrollTop 反推,
 * 所以程序自己的滚动、内容变高都不会误放开。
 * 向下的输入只在离开底部时才放开:流式输出让内容变高的那一帧,不能因为手势就放开。
 */
export function releasesFollow(
  navigation: Navigation,
  viewport: { readonly overflows: boolean; readonly atEnd: boolean },
): boolean {
  switch (navigation.source) {
    case "wheel":
    case "key":
      return navigation.direction === "up" ? viewport.overflows : !viewport.atEnd;
    case "touch":
      return !viewport.atEnd;
    case "scrollbar":
      return viewport.overflows;
  }
}

/**
 * 是否在底部。高度必须是上一次绘制时的(seenHeight),不能读实时的 scrollHeight:
 * 读它会强制布局,把已提交但还没绘制的流式新内容算进来,用户明明在画面底部也会被判成"离底"。
 */
export function isAtEnd(metrics: {
  readonly seenHeight: number;
  readonly scrollTop: number;
  readonly clientHeight: number;
}): boolean {
  return metrics.seenHeight - metrics.scrollTop - metrics.clientHeight <= END_PX;
}

/** 浮在时间线底部的输入区有多高(ThreadView 写进 `--dock-height`),它挡住的那块不算可见。 */
export const dockHeight = (element: HTMLElement): number =>
  Number.parseFloat(getComputedStyle(element).getPropertyValue("--dock-height")) || 0;

const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

// 滚轮落在内部可滚动区(思考、工具组)且它还能往这个方向滚时,是内部在滚,不算时间线的导航。
function innerScrollConsumes(target: EventTarget | null, root: HTMLElement, deltaY: number) {
  for (let el = target; el instanceof HTMLElement && el !== root; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight) continue;
    if (!/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    if (deltaY < 0 ? el.scrollTop > 0 : el.scrollTop + el.clientHeight < el.scrollHeight - 1)
      return true;
  }
  return false;
}

/**
 * 内容变高时一直跟到底:ResizeObserver 盯着内容列,流式文本、图片、代码高亮、新增行
 * 不管怎么撑高都在绘制前补一次滚动。跟随只被用户的滚轮/触摸/滚动条/按键放开,
 * 回到底部再自动恢复。
 *
 * `detached`:时间线挂着的那段没到对话末尾(长对话跳到了早期回合,见 timelineWindow)。这时画面底部
 * 不是真正的底部:不跟随,滚到底也不恢复跟随(由时间线往下接着挂),一直显示"滚动到底部"。
 */
export function useFollowEnd<S extends HTMLElement, C extends HTMLElement>(detached = false) {
  const scrollRef = useRef<S>(null);
  const contentRef = useRef<C>(null);
  const following = useRef(true);
  const touching = useRef(false);
  // scrollToEnd 发起平滑滚动期间记录目标高度与截止时刻,避免紧随其后的 ResizeObserver 用瞬移打断动画
  const smoothScroll = useRef<{ height: number; until: number } | null>(null);
  // jumpTo 发起的平滑滚动:从底部出发的头几帧还算"在底部",不能因此恢复跟随把它打断
  const jump = useRef<{ top: number; until: number } | null>(null);
  // 用户自己滚过几次(滚轮、触摸、按键、滚动条):跳转后的位置校正一碰到用户操作就作废
  const navigations = useRef(0);
  // 每次跳转、回到底部加一:旧的校正作废
  const jumpToken = useRef(0);
  // 放开跟随且离开了底部:显示"滚动到底部"
  const [away, setAway] = useState(false);
  const detachedRef = useRef(detached);
  useLayoutEffect(() => {
    detachedRef.current = detached;
    if (!detached) return;
    following.current = false;
    smoothScroll.current = null;
    jump.current = null;
    setAway(true);
  }, [detached]);

  const follow = useCallback(() => {
    jumpToken.current += 1;
    following.current = true;
    jump.current = null;
    setAway(false);
  }, []);

  useEffect(() => {
    const root = scrollRef.current;
    const content = contentRef.current;
    if (root === null || content === null) return;
    // 最近一次绘制时的内容高度,由 ResizeObserver 回调更新;滚动事件先于布局触发,
    // 此时 scrollTop 对应的是它,而不是流式新提交、还没画出来的实时高度。
    let seenHeight = root.scrollHeight;
    const atEnd = () =>
      isAtEnd({ seenHeight, scrollTop: root.scrollTop, clientHeight: root.clientHeight });
    const isSmoothing = () =>
      smoothScroll.current !== null && performance.now() < smoothScroll.current.until;
    const overflows = () => root.scrollHeight > root.clientHeight;
    const navigate = (navigation: Navigation) => {
      navigations.current += 1;
      if (
        following.current &&
        releasesFollow(navigation, { overflows: overflows(), atEnd: atEnd() || isSmoothing() })
      ) {
        following.current = false;
        smoothScroll.current = null;
      }
    };
    const snap = () => {
      if (following.current && !touching.current) {
        if (isSmoothing()) {
          if (root.scrollHeight !== smoothScroll.current!.height) {
            smoothScroll.current!.height = root.scrollHeight;
            root.scrollTo({ top: root.scrollHeight, behavior: "smooth" });
          }
        } else {
          smoothScroll.current = null;
          root.scrollTop = root.scrollHeight;
        }
      }
      seenHeight = root.scrollHeight;
    };
    // 回到底部恢复跟随,并立刻补上滚动期间已经长出来的内容
    const resume = () => {
      smoothScroll.current = null;
      follow();
      snap();
    };
    const onScroll = () => {
      if (following.current) {
        if (smoothScroll.current !== null && atEnd()) smoothScroll.current = null;
        return;
      }
      const target = jump.current;
      if (target !== null) {
        if (performance.now() < target.until && Math.abs(root.scrollTop - target.top) > 1)
          return setAway(true);
        jump.current = null;
      }
      if (atEnd() && !detachedRef.current) resume();
      else setAway(true);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || innerScrollConsumes(event.target, root, event.deltaY)) return;
      navigate({ source: "wheel", direction: event.deltaY < 0 ? "up" : "down" });
    };
    const onTouchStart = () => (touching.current = true);
    const onTouchEnd = () => {
      touching.current = false;
      if (!following.current && !detachedRef.current && atEnd()) resume();
    };
    const onTouchMove = () => navigate({ source: "touch" });
    // 是否正按着滚动条:只有拖滚动条的松手才去判断恢复跟随(别处松手时可能正有程序滚动在路上,比如目录跳转)
    let onScrollbar = false;
    const onPointerDown = (event: PointerEvent) => {
      const scrollbar = Math.max(16, root.offsetWidth - root.clientWidth);
      onScrollbar =
        event.target === root && root.getBoundingClientRect().right - event.clientX <= scrollbar;
      if (onScrollbar) navigate({ source: "scrollbar" });
    };
    // 拖滚动条或点了滚动条却没动:松手时在底部就恢复跟随
    const onPointerUp = () => {
      if (!onScrollbar) return;
      onScrollbar = false;
      if (!following.current && !detachedRef.current && atEnd()) resume();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      const direction = UP_KEYS.has(event.key) ? "up" : DOWN_KEYS.has(event.key) ? "down" : null;
      if (
        direction === null ||
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        isEditable(event.target) ||
        !(
          event.target === document.body ||
          event.target === document.documentElement ||
          (event.target instanceof Node && root.contains(event.target))
        )
      )
        return;
      navigate({ source: "key", direction });
    };

    const observer = new ResizeObserver(snap);
    observer.observe(content, { box: "border-box" });
    observer.observe(root);
    snap();
    root.addEventListener("scroll", onScroll, { passive: true });
    root.addEventListener("wheel", onWheel, { passive: true });
    root.addEventListener("touchstart", onTouchStart, { passive: true });
    root.addEventListener("touchmove", onTouchMove, { passive: true });
    root.addEventListener("touchend", onTouchEnd, { passive: true });
    root.addEventListener("touchcancel", onTouchEnd, { passive: true });
    root.addEventListener("pointerdown", onPointerDown, { passive: true });
    window.addEventListener("pointerup", onPointerUp, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      observer.disconnect();
      root.removeEventListener("scroll", onScroll);
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("touchstart", onTouchStart);
      root.removeEventListener("touchmove", onTouchMove);
      root.removeEventListener("touchend", onTouchEnd);
      root.removeEventListener("touchcancel", onTouchEnd);
      root.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [follow]);

  const scrollToEnd = useCallback(() => {
    const root = scrollRef.current;
    follow();
    if (root === null) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      smoothScroll.current = null;
      root.scrollTop = root.scrollHeight;
    } else {
      const height = root.scrollHeight;
      smoothScroll.current = { height, until: performance.now() + 500 };
      root.scrollTo({ top: height, behavior: "smooth" });
    }
  }, [follow]);

  // 用户展开了什么(收起的回合、工作组):内容在点击处下方长出来,这时不能再贴底,
  // 否则被点的那一行会被顶出画面。放开跟随后,展开的内容超出底部就显示"滚动到底部",没超出就接着跟随。
  const release = useCallback(() => {
    const root = scrollRef.current;
    following.current = false;
    smoothScroll.current = null;
    if (root === null) return;
    requestAnimationFrame(() => {
      if (following.current) return;
      if (detachedRef.current || root.scrollHeight - root.scrollTop - root.clientHeight > END_PX)
        setAway(true);
      else follow();
    });
  }, [follow]);

  // 跳到某个元素(对话目录)或一段文字(对话内查找):放开跟随再滚,之后由 onScroll 决定显示"滚动到底部"还是恢复跟随。
  // 不用 scrollIntoView:它会连带滚动 overflow: hidden 的祖先(.thread、.thread-body)。
  // "center" 在没被底部输入区挡住的那部分视口里居中。
  const jumpTo = useCallback(
    (
      target: Element | Range,
      behavior: "smooth" | "instant",
      align: "start" | "center" = "start",
    ) => {
      const root = scrollRef.current;
      if (root === null) return;
      const desiredTop = () => {
        const rect = target.getBoundingClientRect();
        const offset = rect.top - root.getBoundingClientRect().top + root.scrollTop;
        return align === "start"
          ? offset - JUMP_MARGIN_PX
          : offset - (root.clientHeight - dockHeight(root) - rect.height) / 2;
      };
      const top = desiredTop();
      // 目标已经落在最后一屏:等于回到底部,接着跟随(否则可能根本不触发滚动,跟随就一直放开着);
      // 脱离末尾时最后一屏不是真正的底部,照常滚过去
      if (!detachedRef.current && top >= root.scrollHeight - root.clientHeight - END_PX) {
        if (behavior === "smooth") scrollToEnd();
        else {
          follow();
          smoothScroll.current = null;
          root.scrollTop = root.scrollHeight;
        }
        return;
      }
      following.current = false;
      smoothScroll.current = null;
      const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const smooth = behavior === "smooth" && !reduced;
      const destination = Math.max(0, Math.round(top));
      jump.current = smooth ? { top: destination, until: performance.now() + 1000 } : null;
      root.scrollTo({ top: destination, behavior: smooth ? "smooth" : "instant" });
      // 校正:中间隔着的轮次还没渲染过(content-visibility 按估计高度占位),滚过去它们才有真实高度,
      // 目标会偏。滚完(平滑滚动要等它停下)之后再量几帧,偏了就直接挪到位;用户一动就不管了
      const token = ++jumpToken.current;
      const startedAt = navigations.current;
      const settle = (frames: number) =>
        requestAnimationFrame(() => {
          if (jumpToken.current !== token || navigations.current !== startedAt || following.current)
            return;
          const moving = jump.current;
          if (
            moving !== null &&
            performance.now() < moving.until &&
            Math.abs(root.scrollTop - moving.top) > 1
          ) {
            settle(frames);
            return;
          }
          const desired = Math.max(0, Math.round(desiredTop()));
          if (Math.abs(root.scrollTop - desired) > 2) {
            jump.current = null;
            root.scrollTop = desired;
          }
          if (frames > 0) settle(frames - 1);
        });
      settle(2);
    },
    [follow, scrollToEnd],
  );

  return { scrollRef, contentRef, away, scrollToEnd, release, jumpTo };
}
