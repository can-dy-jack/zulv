import { useCallback, useLayoutEffect, useRef, type UIEvent } from "react";

/** 内部滚动区的内容变多时跟着滚到底(进行中的思考、新增的工具调用、命令输出);用户往上翻了就不动。 */
export function useFollowBottom<T extends HTMLElement>(active: boolean, dependency: unknown) {
  const ref = useRef<T>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const element = ref.current;
    if (active && element !== null && following.current) element.scrollTop = element.scrollHeight;
  }, [active, dependency]);
  const onScroll = useCallback((event: UIEvent<T>) => {
    const el = event.currentTarget;
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);
  return { ref, onScroll };
}
