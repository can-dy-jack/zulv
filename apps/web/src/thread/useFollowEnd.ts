import { useCallback, useEffect, useRef, useState } from "react";

// 离底部不超过这个距离就算"在底部"(小数 scrollTop 的误差)
const END_PX = 4;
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
 */
export function useFollowEnd<S extends HTMLElement, C extends HTMLElement>() {
  const scrollRef = useRef<S>(null);
  const contentRef = useRef<C>(null);
  const following = useRef(true);
  const touching = useRef(false);
  // 放开跟随且离开了底部:显示"滚动到底部"
  const [away, setAway] = useState(false);

  const follow = useCallback(() => {
    following.current = true;
    setAway(false);
  }, []);

  useEffect(() => {
    const root = scrollRef.current;
    const content = contentRef.current;
    if (root === null || content === null) return;
    const atEnd = () => root.scrollHeight - root.scrollTop - root.clientHeight <= END_PX;
    const overflows = () => root.scrollHeight > root.clientHeight;
    const navigate = (navigation: Navigation) => {
      if (
        following.current &&
        releasesFollow(navigation, { overflows: overflows(), atEnd: atEnd() })
      )
        following.current = false;
    };
    const snap = () => {
      if (following.current && !touching.current) root.scrollTop = root.scrollHeight;
    };
    const onScroll = () => {
      if (following.current) return;
      if (atEnd()) follow();
      else setAway(true);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || innerScrollConsumes(event.target, root, event.deltaY)) return;
      navigate({ source: "wheel", direction: event.deltaY < 0 ? "up" : "down" });
    };
    const onTouchStart = () => (touching.current = true);
    const onTouchEnd = () => {
      touching.current = false;
      if (!following.current && atEnd()) follow();
    };
    const onTouchMove = () => navigate({ source: "touch" });
    const onPointerDown = (event: PointerEvent) => {
      const scrollbar = Math.max(16, root.offsetWidth - root.clientWidth);
      if (event.target === root && root.getBoundingClientRect().right - event.clientX <= scrollbar)
        navigate({ source: "scrollbar" });
    };
    // 拖滚动条或点了滚动条却没动:松手时在底部就恢复跟随
    const onPointerUp = () => {
      if (!following.current && atEnd()) follow();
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
    root.scrollTo({ top: root.scrollHeight, behavior: reduced ? "instant" : "smooth" });
  }, [follow]);

  return { scrollRef, contentRef, away, scrollToEnd };
}
