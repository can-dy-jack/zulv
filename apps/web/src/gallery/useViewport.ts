import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  ZOOM_STEP,
  clampScale,
  clampView,
  fitScale,
  isFit,
  toggledScale,
  zoomAt,
  type Size,
  type View,
} from "./viewport.ts";

const DRAG_THRESHOLD = 3;

// 舞台里还摆着上一张/下一张按钮:落在按钮上的指针和双击不是对图片的操作
const onControl = (event: { target: EventTarget }) =>
  event.target instanceof Element && event.target.closest("button") !== null;

interface Latest {
  view: View;
  fit: number;
  natural: Size | null;
  stage: Size;
}

/**
 * 一张图在舞台里的缩放和平移。`free === null` 表示停在"适配窗口"上(跟着窗口大小变);
 * 缩放过之后存的是自由视图,每次渲染都会按当前舞台尺寸重新夹一遍,窗口变小时图不会跑出去。
 * 滚轮缩放(以光标为中心)、拖动平移、双击切换适配/实际大小;点舞台空白处(不是拖动)走 `onBackdrop`。
 */
export function useViewport(onBackdrop: () => void) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Size>({ width: 0, height: 0 });
  const [natural, setNatural] = useState<Size | null>(null);
  const [free, setFree] = useState<View | null>(null);
  const [dragging, setDragging] = useState(false);

  useLayoutEffect(() => {
    const element = stageRef.current;
    if (element === null) return;
    const measure = () => setStage({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const fit = natural === null ? 1 : fitScale(natural, stage);
  const view: View =
    natural === null
      ? { scale: 1, x: 0, y: 0 }
      : free === null
        ? { scale: fit, x: 0, y: 0 }
        : clampView({ ...free, scale: clampScale(free.scale, fit) }, natural, stage);

  const latest = useRef<Latest>({ view, fit, natural, stage });
  useLayoutEffect(() => {
    latest.current = { view, fit, natural, stage };
  });

  /** 缩放到 `scale`(夹在允许范围内);`point` 是相对舞台中心的位置,默认就是中心。 */
  const zoomTo = useCallback((scale: number, point = { x: 0, y: 0 }) => {
    const { view: current, fit: fitted, natural: size, stage: room } = latest.current;
    if (size === null) return;
    const next = clampScale(scale, fitted);
    if (isFit(next, fitted)) setFree(null);
    else setFree(clampView(zoomAt(current, next, point), size, room));
  }, []);

  const zoomBy = (direction: 1 | -1) =>
    zoomTo(latest.current.view.scale * (direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP));
  const toggle = (point?: { x: number; y: number }) =>
    zoomTo(toggledScale(latest.current.view.scale, latest.current.fit), point);

  const centerOffset = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    return rect === undefined
      ? { x: 0, y: 0 }
      : { x: clientX - rect.left - rect.width / 2, y: clientY - rect.top - rect.height / 2 };
  };

  // 滚轮要 preventDefault 才能不让页面跟着滚,React 的 onWheel 是被动监听,只能手动挂
  useEffect(() => {
    const element = stageRef.current;
    if (element === null) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
      const delta = Math.max(-120, Math.min(120, pixels));
      zoomTo(latest.current.view.scale * Math.exp(-delta * (event.ctrlKey ? 0.01 : 0.002)), {
        x: event.clientX - rect.left - rect.width / 2,
        y: event.clientY - rect.top - rect.height / 2,
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomTo]);

  const drag = useRef<{ x: number; y: number; origin: View; moved: boolean } | null>(null);
  const swallowClick = useRef(false);

  const pointerHandlers = {
    onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
      swallowClick.current = false;
      const { view: current, fit: fitted } = latest.current;
      if (event.button !== 0 || onControl(event) || isFit(current.scale, fitted)) return;
      drag.current = { x: event.clientX, y: event.clientY, origin: current, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      const state = drag.current;
      const { natural: size, stage: room } = latest.current;
      if (state === null || size === null) return;
      const dx = event.clientX - state.x;
      const dy = event.clientY - state.y;
      if (!state.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      if (!state.moved) {
        state.moved = true;
        setDragging(true);
      }
      setFree(
        clampView({ ...state.origin, x: state.origin.x + dx, y: state.origin.y + dy }, size, room),
      );
    },
    onPointerUp() {
      swallowClick.current = drag.current?.moved === true;
      drag.current = null;
      setDragging(false);
    },
    onClick(event: ReactMouseEvent<HTMLDivElement>) {
      // 点的是舞台本身(图片之外的空白)才算"点背景";拖动松手那一下的 click 不算
      if (swallowClick.current) swallowClick.current = false;
      else if (event.target === event.currentTarget) onBackdrop();
    },
    onDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
      if (onControl(event)) return;
      toggle(centerOffset(event.clientX, event.clientY));
    },
  };

  return {
    stageRef,
    pointerHandlers,
    natural,
    setNatural,
    view,
    fit,
    atFit: isFit(view.scale, fit),
    dragging,
    zoomIn: () => zoomBy(1),
    zoomOut: () => zoomBy(-1),
    toggle: () => toggle(),
    zoomTo,
  };
}
