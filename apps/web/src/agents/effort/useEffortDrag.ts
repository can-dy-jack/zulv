import {
  useCallback,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import {
  indexToProgress,
  magneticProgress,
  pointerToArcProgress,
  pointerToHorizontalProgress,
  pointerToVerticalProgress,
  progressToIndex,
  stepIndexByKey,
  type BoxRect,
} from "./dragMath.ts";
import type { EffortOption } from "./types.ts";

export type DragGeometry =
  | { readonly kind: "horizontal"; readonly insetPx?: number }
  | { readonly kind: "vertical"; readonly insetPx?: number; readonly invert?: boolean }
  | {
      readonly kind: "arc";
      readonly centerYRatio?: number;
      readonly startAngleDeg?: number;
      readonly endAngleDeg?: number;
    };

export interface UseEffortDragOptions {
  readonly options: ReadonlyArray<EffortOption>;
  readonly value: string;
  readonly onChange: (id: string) => void;
  readonly disabled?: boolean;
  readonly geometry: DragGeometry;
  /** 磁吸强度(0 = 完全线性,0.42 = 明显的机械落槽手感)。 */
  readonly magnetic?: number;
}

export interface UseEffortDragResult<T extends HTMLElement = HTMLDivElement> {
  readonly trackRef: RefObject<T | null>;
  readonly hasSelection: boolean;
  readonly activeIndex: number;
  readonly activeOption: EffortOption | undefined;
  /** 用于视觉渲染的归一化位置 [0, 1]:拖拽中连续跟手(含磁吸),松手后精准落回档位。 */
  readonly visualProgress: number;
  /** 未经磁吸的原始进度 [0, 1],适合做局部高光或拖拽速度反馈。 */
  readonly rawProgress: number;
  /** 拖拽瞬时速度(有正负方向,松手归零),适合做流体拉伸或微倾效。 */
  readonly velocity: number;
  readonly dragging: boolean;
  readonly selectIndex: (index: number) => void;
  readonly handlers: {
    readonly onPointerDown: (event: PointerEvent<T>) => void;
    readonly onPointerMove: (event: PointerEvent<T>) => void;
    readonly onPointerUp: (event: PointerEvent<T>) => void;
    readonly onPointerCancel: (event: PointerEvent<T>) => void;
    readonly onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  };
}

function measureProgress(clientX: number, clientY: number, rect: BoxRect, geometry: DragGeometry) {
  switch (geometry.kind) {
    case "horizontal":
      return pointerToHorizontalProgress(clientX, rect, geometry.insetPx ?? 0);
    case "vertical":
      return pointerToVerticalProgress(
        clientY,
        rect,
        geometry.insetPx ?? 0,
        geometry.invert ?? true,
      );
    case "arc":
      return pointerToArcProgress(clientX, clientY, rect, {
        ...(geometry.centerYRatio === undefined ? {} : { centerYRatio: geometry.centerYRatio }),
        ...(geometry.startAngleDeg === undefined ? {} : { startAngleDeg: geometry.startAngleDeg }),
        ...(geometry.endAngleDeg === undefined ? {} : { endAngleDeg: geometry.endAngleDeg }),
      });
  }
}

/**
 * 统一的思考强度拖拽与键盘交互 hook:
 * - 使用 Pointer Capture,拖出轨道范围也不会断;
 * - 拖拽时实时更新连续进度与磁吸落槽,同时跨档即时触发 onChange;
 * - 支持键盘方向键 / Home / End / PageUp / PageDown 无障碍操作。
 */
export function useEffortDrag<T extends HTMLElement = HTMLDivElement>({
  options,
  value,
  onChange,
  disabled = false,
  geometry,
  magnetic = 0.4,
}: UseEffortDragOptions): UseEffortDragResult<T> {
  const trackRef = useRef<T | null>(null);
  const pointerIdRef = useRef<number | null>(null);
  const lastProgressRef = useRef<number>(0);

  const count = options.length;
  const foundIndex = options.findIndex((item) => item.id === value);
  const hasSelection = foundIndex >= 0;
  const activeIndex = hasSelection ? foundIndex : 0;
  const activeOption = options[activeIndex];
  const committedProgress = hasSelection ? indexToProgress(activeIndex, count) : 0;

  const [dragging, setDragging] = useState(false);
  const [dragProgress, setDragProgress] = useState<number>(committedProgress);
  const [velocity, setVelocity] = useState(0);

  const commitIndex = useCallback(
    (index: number) => {
      const target = options[index];
      if (target !== undefined && target.id !== value) onChange(target.id);
    },
    [onChange, options, value],
  );

  const selectIndex = useCallback(
    (index: number) => {
      if (disabled || count === 0) return;
      const clamped = Math.min(count - 1, Math.max(0, index));
      commitIndex(clamped);
    },
    [commitIndex, count, disabled],
  );

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number, isMove: boolean) => {
      const el = trackRef.current;
      if (el === null || count === 0) return;
      const rect = el.getBoundingClientRect();
      const nextRaw = measureProgress(clientX, clientY, rect, geometry);
      const delta = isMove ? nextRaw - lastProgressRef.current : 0;
      lastProgressRef.current = nextRaw;
      setDragProgress(nextRaw);
      setVelocity(Math.max(-1, Math.min(1, delta * 18)));
      const nextIndex = progressToIndex(nextRaw, count);
      commitIndex(nextIndex);
    },
    [commitIndex, count, geometry],
  );

  const onPointerDown = useCallback(
    (event: PointerEvent<T>) => {
      if (disabled || count === 0 || event.button !== 0) return;
      event.preventDefault();
      const el = trackRef.current;
      if (el !== null) {
        el.focus({ preventScroll: true });
        if (typeof el.setPointerCapture === "function") {
          try {
            el.setPointerCapture(event.pointerId);
          } catch {
            // 某些合成事件环境不支持 capture,忽略即可
          }
        }
      }
      pointerIdRef.current = event.pointerId;
      setDragging(true);
      updateFromPointer(event.clientX, event.clientY, false);
    },
    [count, disabled, updateFromPointer],
  );

  const onPointerMove = useCallback(
    (event: PointerEvent<T>) => {
      if (pointerIdRef.current !== event.pointerId || disabled) return;
      updateFromPointer(event.clientX, event.clientY, true);
    },
    [disabled, updateFromPointer],
  );

  const endDrag = useCallback((event: PointerEvent<T>) => {
    if (pointerIdRef.current !== event.pointerId) return;
    pointerIdRef.current = null;
    const el = trackRef.current;
    if (el !== null && typeof el.releasePointerCapture === "function") {
      try {
        if (el.hasPointerCapture?.(event.pointerId)) el.releasePointerCapture(event.pointerId);
      } catch {
        // 忽略释放异常
      }
    }
    setDragging(false);
    setVelocity(0);
  }, []);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (disabled || count === 0) return;
      const orientation = geometry.kind === "vertical" ? "vertical" : "horizontal";
      const next = stepIndexByKey(event.key, activeIndex, count, orientation);
      if (next === null) return;
      event.preventDefault();
      event.stopPropagation();
      commitIndex(next);
    },
    [activeIndex, commitIndex, count, disabled, geometry.kind],
  );

  const rawProgress = dragging ? dragProgress : committedProgress;
  const visualProgress = dragging
    ? magneticProgress(dragProgress, count, magnetic)
    : committedProgress;

  return {
    trackRef,
    hasSelection,
    activeIndex,
    activeOption,
    visualProgress,
    rawProgress,
    velocity,
    dragging,
    selectIndex,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onKeyDown,
    },
  };
}
