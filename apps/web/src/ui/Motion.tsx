import { AnimatePresence, LazyMotion, MotionConfig, domMax, m } from "motion/react";
import type { ReactNode } from "react";
import styles from "./Motion.module.css";

/** 与 `theme/base.css` 的 `--duration-*` / `--ease` 保持一致(motion 吃数字,读不了 CSS 变量)。 */
export const MOTION_DURATION = { fast: 0.12, base: 0.18, slow: 0.26 } as const;
export const MOTION_EASE = [0.2, 0, 0, 1] as const;
/** 对应 `--ease-out-strong`:滑入、弹出的表面用。 */
export const MOTION_EASE_OUT_STRONG = [0.32, 0.72, 0, 1] as const;
export const MOTION_TRANSITION = { duration: MOTION_DURATION.base, ease: MOTION_EASE } as const;

/** 全局只挂一次:按需加载 motion 特性,并遵守系统的"减少动画"(位移/布局动画关掉,只留透明度)。 */
export function MotionProvider({ children }: { readonly children: ReactNode }) {
  return (
    <LazyMotion features={domMax}>
      <MotionConfig reducedMotion="user">{children}</MotionConfig>
    </LazyMotion>
  );
}

const OFFSETS = {
  up: { x: 0, y: 6 },
  right: { x: 10, y: 0 },
  none: { x: 0, y: 0 },
} as const;

interface FadeInProps {
  readonly children: ReactNode;
  readonly className?: string | undefined;
  /** `false` 时不播进场动画(例如时间线首次渲染时已有的历史条目)。 */
  readonly animate?: boolean;
  /** 从哪个方向滑入,默认从下方轻微上移。 */
  readonly from?: keyof typeof OFFSETS;
  /** 作为面板内容的根:铺满父级(纵向 flex)。 */
  readonly fill?: boolean;
}

/** 挂载时淡入加轻微位移。只管进场,不处理退出(面板的显隐由 `SplitGroup` 决定)。 */
export function FadeIn({ children, className, animate = true, from = "up", fill }: FadeInProps) {
  return (
    <m.div
      className={[fill === true ? styles.fill : "", className ?? ""].filter(Boolean).join(" ")}
      initial={animate ? { opacity: 0, ...OFFSETS[from] } : false}
      animate={{ opacity: 1, x: 0, y: 0 }}
      transition={MOTION_TRANSITION}
    >
      {children}
    </m.div>
  );
}

const ICON_HIDDEN = { opacity: 0, scale: 0.5 } as const;
const ICON_SHOWN = { opacity: 1, scale: 1 } as const;
const ICON_TRANSITION = { duration: MOTION_DURATION.fast, ease: MOTION_EASE } as const;

/** 同一位置切换图标(复制 → 已复制):`id` 变了,旧图标缩小淡出,新图标在原处放大淡入。首次渲染不播。 */
export function IconSwap({ id, children }: { readonly id: string; readonly children: ReactNode }) {
  return (
    <span className={styles.swap}>
      <AnimatePresence initial={false}>
        <m.span
          key={id}
          className={styles.swapItem}
          initial={ICON_HIDDEN}
          animate={ICON_SHOWN}
          exit={ICON_HIDDEN}
          transition={ICON_TRANSITION}
        >
          {children}
        </m.span>
      </AnimatePresence>
    </span>
  );
}

/** 共享元素滑块:同一个 `layoutId` 下,谁被选中就渲染在谁里面,切换时自动滑过去。 */
export function SlidingThumb({
  layoutId,
  className,
}: {
  readonly layoutId: string;
  readonly className: string | undefined;
}) {
  return <m.span layoutId={layoutId} className={className} transition={MOTION_TRANSITION} />;
}
