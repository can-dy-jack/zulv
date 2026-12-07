export const DEFAULT_WINDOW_SIZE = { width: 1280, height: 860 } as const;
export const MIN_WINDOW_SIZE = { width: 720, height: 480 } as const;

export interface Bounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 记下来的窗口状态:`bounds` 永远是"还原后"的位置和大小(最大化时也是),`maximized` 单独记。 */
export interface WindowState {
  readonly bounds: Bounds;
  readonly maximized: boolean;
}

// 贴着屏幕边缘的窗口可能被报告多出 1px
const EDGE_TOLERANCE = 1;

const isInt = (value: unknown): value is number => Number.isInteger(value);

/** 读磁盘上的 JSON:字段缺失、不是整数、小于最小尺寸都当没有记录。 */
export function parseWindowState(value: unknown): WindowState | null {
  if (typeof value !== "object" || value === null) return null;
  const { bounds, maximized } = value as { bounds?: Record<string, unknown>; maximized?: unknown };
  if (typeof bounds !== "object" || bounds === null) return null;
  const { x, y, width, height } = bounds;
  if (!isInt(x) || !isInt(y) || !isInt(width) || !isInt(height)) return null;
  if (width < MIN_WINDOW_SIZE.width || height < MIN_WINDOW_SIZE.height) return null;
  return { bounds: { x, y, width, height }, maximized: maximized === true };
}

function fitsWithin(window: Bounds, display: Bounds): boolean {
  return (
    window.x >= display.x - EDGE_TOLERANCE &&
    window.y >= display.y - EDGE_TOLERANCE &&
    window.x + window.width <= display.x + display.width + EDGE_TOLERANCE &&
    window.y + window.height <= display.y + display.height + EDGE_TOLERANCE
  );
}

/**
 * 启动时的窗口位置和大小:记下来的窗口完整落在某块当前连接的显示器里才恢复(外接屏拔掉后不会开到屏幕外面),
 * 否则只用默认大小,位置交给系统居中。
 */
export function resolveInitialBounds(
  saved: WindowState | null,
  displays: readonly Bounds[],
): Bounds | { readonly width: number; readonly height: number } {
  if (saved !== null && displays.some((display) => fitsWithin(saved.bounds, display)))
    return saved.bounds;
  return DEFAULT_WINDOW_SIZE;
}

export function sameWindowState(a: WindowState, b: WindowState): boolean {
  return (
    a.maximized === b.maximized &&
    a.bounds.x === b.bounds.x &&
    a.bounds.y === b.bounds.y &&
    a.bounds.width === b.bounds.width &&
    a.bounds.height === b.bounds.height
  );
}
