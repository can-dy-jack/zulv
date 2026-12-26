import { CircleCheck, Info, OctagonAlert, TriangleAlert, X } from "lucide-react";
import { m } from "motion/react";
import { Toast as ToastPrimitive } from "radix-ui";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "./Button.tsx";
import { MOTION_DURATION, MOTION_EASE_OUT_STRONG } from "./Motion.tsx";
import styles from "./Toast.module.css";
import { useToastPosition } from "./toastPrefs.ts";
import { layoutStack, type StackSlot } from "./toastStack.ts";
import { toast, useToasts, type ToastItem } from "./toastStore.ts";

const ICONS = {
  success: CircleCheck,
  info: Info,
  warning: TriangleAlert,
  error: OctagonAlert,
} as const;

/** 代替 `Infinity` 交给 Radix 的时长,约 12 天。 */
const PERSISTENT_MS = 2 ** 30;

/** 进场从锚定边滑进来的距离,和退场往回收的距离。 */
const ENTER_PX = 64;
const EXIT_PX = 16;

type Side = "top" | "bottom";

/** 点按钮不把焦点从输入框里抢走(否则关掉一条提示,正在打字的地方就失焦了);键盘聚焦不受影响。 */
const keepFocus = (event: ReactMouseEvent) => event.preventDefault();

/**
 * 指针停在提示上,或用键盘把焦点移进来时展开。
 * 提示是 portal 进列表的,React 事件冒不到列表上,要用原生事件。
 */
function useExpanded(viewport: HTMLElement | null, count: number): boolean {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (viewport === null) return;
    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    const focusIn = (event: FocusEvent) => {
      // 只认键盘聚焦,免得鼠标点过之后一直撑开
      if (event.target instanceof Element && event.target.matches(":focus-visible"))
        setFocused(true);
    };
    const focusOut = (event: FocusEvent) => {
      if (!viewport.contains(event.relatedTarget as Node | null)) setFocused(false);
    };
    viewport.addEventListener("pointerenter", enter);
    viewport.addEventListener("pointerleave", leave);
    viewport.addEventListener("focusin", focusIn);
    viewport.addEventListener("focusout", focusOut);
    return () => {
      viewport.removeEventListener("pointerenter", enter);
      viewport.removeEventListener("pointerleave", leave);
      viewport.removeEventListener("focusin", focusIn);
      viewport.removeEventListener("focusout", focusOut);
    };
  }, [viewport]);
  // 指针或焦点所在的元素被移出 DOM 时浏览器不保证发离开事件,没有提示了就复位
  useEffect(() => {
    if (count > 0) return;
    setHovered(false);
    setFocused(false);
  }, [count]);
  return count > 1 && (hovered || focused);
}

interface ToastCardProps {
  readonly item: ToastItem;
  readonly slot: StackSlot;
  readonly side: Side;
  readonly onHeight: (id: string, height: number | undefined) => void;
}

function ToastCard({ item, slot, side, onHeight }: ToastCardProps) {
  const { t } = useTranslation();
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  // 量内容自己的高度:外层卡片的高度是动画出来的,缩放也不影响 offsetHeight
  useLayoutEffect(() => {
    if (body === null) return;
    const report = () => onHeight(item.id, body.offsetHeight);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(body);
    return () => {
      observer.disconnect();
      onHeight(item.id, undefined);
    };
  }, [body, item.id, onHeight]);

  const inward = side === "top" ? 1 : -1;
  const y = inward * slot.offset;
  const height = slot.height ?? "auto";
  const Icon = item.tone === "default" ? null : ICONS[item.tone];

  return (
    <ToastPrimitive.Root
      asChild
      forceMount
      open={item.open}
      onOpenChange={(open) => {
        if (!open) toast.dismiss(item.id);
      }}
      // Radix 只在 open 或 duration 变化时重新计时,所以同一条被更新时让它差 1ms。
      // 也不能传 Infinity:它直接返回、不清掉上一个定时器,改成错误的提示照样会被关掉
      duration={Math.min(item.duration, PERSISTENT_MS) + (item.revision % 2)}
      type={item.tone === "error" || item.tone === "warning" ? "foreground" : "background"}
      // 不做滑动关闭:拖过错误文字要能选中复制。阻止默认就不会进入 Radix 的滑动判定
      onPointerMove={(event) => event.preventDefault()}
    >
      <m.li
        className={styles.toast}
        data-side={side}
        data-tone={item.tone}
        inert={slot.hidden || !item.open}
        style={{
          zIndex: slot.zIndex,
          // 必须是内联样式,才盖得过 Radix 写的值:弹窗打开前就在的提示会被设成 pointer-events: none,
          // 点它反而会关掉弹窗;Radix 还默认禁止选中文字
          pointerEvents: slot.hidden ? "none" : "auto",
          userSelect: "text",
          touchAction: "auto",
        }}
        initial={{ opacity: 0, y: -inward * ENTER_PX, scale: 1 }}
        animate={
          item.open
            ? { opacity: slot.hidden ? 0 : 1, y, scale: slot.scale, height }
            : { opacity: 0, y: y - inward * EXIT_PX, scale: 0.95, height }
        }
        transition={{ duration: MOTION_DURATION.slow, ease: MOTION_EASE_OUT_STRONG }}
      >
        <div className={styles.clip} data-content-hidden={slot.contentHidden ? "" : undefined}>
          <div ref={setBody} className={styles.body}>
            {Icon !== null && (
              <Icon className={styles.icon} size={16} strokeWidth={1.75} aria-hidden />
            )}
            <div className={styles.text}>
              <ToastPrimitive.Title className={styles.title}>{item.title}</ToastPrimitive.Title>
              {item.description !== undefined && (
                <ToastPrimitive.Description className={styles.description}>
                  {item.description}
                </ToastPrimitive.Description>
              )}
            </div>
            {item.action !== undefined && (
              <ToastPrimitive.Action asChild altText={item.action.label}>
                <Button
                  size="sm"
                  className={styles.action}
                  onMouseDown={keepFocus}
                  onClick={item.action.onClick}
                >
                  {item.action.label}
                </Button>
              </ToastPrimitive.Action>
            )}
            <ToastPrimitive.Close asChild>
              <Button
                variant="ghost"
                size="xs"
                icon
                className={styles.close}
                aria-label={t("toast.close")}
                onMouseDown={keepFocus}
              >
                <X size={14} strokeWidth={1.75} aria-hidden />
              </Button>
            </ToastPrimitive.Close>
          </div>
        </div>
      </m.li>
    </ToastPrimitive.Root>
  );
}

/** 应用内提示的列表,整个应用挂一次;弹提示用 `toastStore.ts` 的 `toast`。 */
export function Toaster() {
  const { t } = useTranslation();
  const items = useToasts();
  const position = useToastPosition();
  const [side, align] = position.split("-") as [Side, "left" | "center" | "right"];
  const [viewport, setViewport] = useState<HTMLOListElement | null>(null);
  const [heights, setHeights] = useState<Record<string, number>>({});
  const onHeight = useCallback((id: string, height: number | undefined) => {
    setHeights((current) => {
      if (current[id] === height) return current;
      const { [id]: _removed, ...rest } = current;
      return height === undefined ? rest : { ...rest, [id]: height };
    });
  }, []);
  const expanded = useExpanded(viewport, items.length);
  const slots = layoutStack(items, heights, expanded);

  return (
    <ToastPrimitive.Provider label={t("toast.announce")}>
      {items.map((item) => (
        <ToastCard
          key={item.id}
          item={item}
          slot={slots.get(item.id)!}
          side={side}
          onHeight={onHeight}
        />
      ))}
      <ToastPrimitive.Viewport
        ref={setViewport}
        className={`${styles.viewport} no-drag`}
        data-side={side}
        data-align={align}
        data-expanded={expanded ? "" : undefined}
        label={t("toast.region")}
      />
    </ToastPrimitive.Provider>
  );
}
