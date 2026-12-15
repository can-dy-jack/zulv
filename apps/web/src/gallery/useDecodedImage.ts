import { useEffect, useRef, useState, type RefObject } from "react";

// 解码完成过的地址:重新挂载(虚拟滚动、切线程、回合收起)时直接显示,不再走占位。只留最近的一些。
const DECODED_LIMIT = 200;
const decoded = new Set<string>();
function remember(src: string) {
  decoded.delete(src);
  decoded.add(src);
  if (decoded.size > DECODED_LIMIT) decoded.delete(decoded.values().next().value!);
}

// 没有 Image(服务端渲染、测试)时没法预解码,直接当作就绪,照常输出 <img>
const canPreload = typeof Image !== "undefined";

/**
 * 图片先在 DOM 之外加载并解码(`decode()` 在后台线程做),就绪后才让真正的 <img> 上屏:
 * 大图直接插进页面会在主线程上解码、卡一下,流式输出时更明显。出错也算就绪,让 <img> 自己走它的 onError。
 * `lazy` 时等 `anchor`(占位元素)快滚进可视区才开始加载,和 loading="lazy" 一样不抢带宽。
 */
export function useDecodedImage(
  src: string | undefined,
  options: {
    readonly referrerPolicy?: React.HTMLAttributeReferrerPolicy | undefined;
    readonly lazy?: boolean;
    readonly anchor?: RefObject<Element | null>;
  } = {},
): boolean {
  const { referrerPolicy, lazy = false, anchor } = options;
  const [ready, setReady] = useState(
    () => !canPreload || src === undefined || src === "" || decoded.has(src),
  );
  const policy = useRef(referrerPolicy);
  policy.current = referrerPolicy;

  useEffect(() => {
    if (ready || src === undefined) return;
    let live = true;
    let loader: HTMLImageElement | null = null;
    const done = () => {
      if (!live) return;
      remember(src);
      setReady(true);
    };
    const start = () => {
      loader = new Image();
      if (policy.current !== undefined) loader.referrerPolicy = policy.current;
      loader.src = src;
      loader.decode().then(done, done);
    };
    const element = anchor?.current;
    if (!lazy || element === null || element === undefined) {
      start();
      return () => {
        live = false;
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        start();
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(element);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [src, ready, lazy, anchor]);

  return ready;
}
