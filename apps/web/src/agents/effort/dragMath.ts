export interface BoxRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** 限制在 [0, 1],NaN 或 Infinity 退回 0。 */
export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** 档位下标转归一化进度 [0, 1]。 */
export function indexToProgress(index: number, count: number): number {
  if (count <= 1) return 0;
  return clamp01(index / (count - 1));
}

/** 归一化进度吸附到最近的档位下标。 */
export function progressToIndex(progress: number, count: number): number {
  if (count <= 1) return 0;
  return Math.min(count - 1, Math.max(0, Math.round(clamp01(progress) * (count - 1))));
}

/**
 * 磁吸棘轮曲线:拖拽经过每个档位刻度时略微放慢、跨过中点后干脆切入下一档,
 * 既保持连续跟手,又有类似机械刻度盘的"落槽感"。
 */
export function magneticProgress(rawProgress: number, count: number, strength = 0.42): number {
  if (count <= 1) return 0;
  const clamped = clamp01(rawProgress);
  const scaled = clamped * (count - 1);
  const nearest = Math.round(scaled);
  const delta = scaled - nearest; // [-0.5, 0.5]
  const norm = delta * 2; // [-1, 1]
  const abs = Math.abs(norm);
  const warped = Math.sign(norm) * ((1 - strength) * abs + strength * abs * abs * abs) * 0.5;
  return clamp01((nearest + warped) / (count - 1));
}

/** 水平轨道指针位置 -> [0, 1]。 */
export function pointerToHorizontalProgress(
  clientX: number,
  rect: Pick<BoxRect, "left" | "width">,
  insetPx = 0,
): number {
  const usable = rect.width - insetPx * 2;
  if (usable <= 0) return 0;
  return clamp01((clientX - (rect.left + insetPx)) / usable);
}

/** 垂直轨道指针位置 -> [0, 1];invert = true 表示底部为 0、顶部为 1(推子手感)。 */
export function pointerToVerticalProgress(
  clientY: number,
  rect: Pick<BoxRect, "top" | "height">,
  insetPx = 0,
  invert = true,
): number {
  const usable = rect.height - insetPx * 2;
  if (usable <= 0) return 0;
  const topDown = clamp01((clientY - (rect.top + insetPx)) / usable);
  return invert ? 1 - topDown : topDown;
}

/**
 * 弧形仪表盘指针位置 -> [0, 1]。
 * 圆心在水平居中、垂直 centerYRatio 处,0° 指向正上方(12 点钟),左负右正。
 */
export function pointerToArcProgress(
  clientX: number,
  clientY: number,
  rect: BoxRect,
  options?: {
    readonly centerYRatio?: number;
    readonly startAngleDeg?: number;
    readonly endAngleDeg?: number;
  },
): number {
  const centerYRatio = options?.centerYRatio ?? 0.78;
  const startAngleDeg = options?.startAngleDeg ?? -110;
  const endAngleDeg = options?.endAngleDeg ?? 110;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height * centerYRatio;
  const dx = clientX - cx;
  const dy = clientY - cy;
  if (dx === 0 && dy === 0) return 0.5;
  // atan2(dx, -dy): 正上方为 0°,右侧为正,左侧为负
  const angleDeg = (Math.atan2(dx, -dy) * 180) / Math.PI;
  const span = endAngleDeg - startAngleDeg;
  if (span <= 0) return 0;
  return clamp01((angleDeg - startAngleDeg) / span);
}

/** 键盘方向键在档位间移动;不认识的按键返回 null。 */
export function stepIndexByKey(
  key: string,
  current: number,
  count: number,
  orientation: "horizontal" | "vertical" = "horizontal",
): number | null {
  if (count <= 0) return null;
  const last = count - 1;
  switch (key) {
    case "ArrowRight":
      return orientation === "vertical" ? null : Math.min(last, current + 1);
    case "ArrowUp":
      return Math.min(last, current + 1);
    case "ArrowLeft":
      return orientation === "vertical" ? null : Math.max(0, current - 1);
    case "ArrowDown":
      return Math.max(0, current - 1);
    case "PageUp":
      return Math.min(last, current + 2);
    case "PageDown":
      return Math.max(0, current - 2);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}
