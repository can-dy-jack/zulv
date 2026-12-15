export interface Size {
  readonly width: number;
  readonly height: number;
}

/** `scale` 相对图片原始尺寸;`x`/`y` 是图片中心相对舞台中心的偏移(px)。 */
export interface View {
  readonly scale: number;
  readonly x: number;
  readonly y: number;
}

/** 适配窗口时四周留的空白。 */
export const FIT_MARGIN = 24;
export const MAX_SCALE = 8;
export const ZOOM_STEP = 1.25;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** 恰好放进舞台的缩放比;小图不放大超过原始尺寸。 */
export function fitScale(natural: Size, stage: Size): number {
  if (natural.width <= 0 || natural.height <= 0) return 1;
  const room = {
    width: Math.max(1, stage.width - FIT_MARGIN * 2),
    height: Math.max(1, stage.height - FIT_MARGIN * 2),
  };
  return Math.min(1, room.width / natural.width, room.height / natural.height);
}

/** 缩放范围:不小于适配比,不大于 8 倍(适配比本身更大时以它为准)。 */
export const clampScale = (scale: number, fit: number): number =>
  clamp(scale, fit, Math.max(MAX_SCALE, fit));

/** 放大后图片比舞台大的方向才能拖动,偏移不能把图拖出边界;图片比舞台小的方向固定居中。 */
export function clampView(view: View, natural: Size, stage: Size): View {
  const limit = (shown: number, room: number) => Math.max(0, (shown - room) / 2);
  const maxX = limit(natural.width * view.scale, stage.width);
  const maxY = limit(natural.height * view.scale, stage.height);
  return { scale: view.scale, x: clamp(view.x, -maxX, maxX), y: clamp(view.y, -maxY, maxY) };
}

/** 缩放到 `scale`,并让 `point`(相对舞台中心)下的那一点留在原地。 */
export function zoomAt(view: View, scale: number, point: { x: number; y: number }): View {
  const ratio = scale / view.scale;
  return {
    scale,
    x: point.x - (point.x - view.x) * ratio,
    y: point.y - (point.y - view.y) * ratio,
  };
}

/** 双击 / "适配 ↔ 实际大小"按钮:已经放大过就回到适配,否则放大到原始尺寸(原图本来就不超过窗口时放大到 2 倍)。 */
export function toggledScale(scale: number, fit: number): number {
  if (scale > fit * 1.001) return fit;
  return fit < 1 ? 1 : 2;
}

/** 当前停在适配比上(允许一点浮点误差)。 */
export const isFit = (scale: number, fit: number): boolean => scale <= fit * 1.001;

/** 在 `[0, length)` 里移动,到头就停。 */
export const stepIndex = (index: number, delta: number, length: number): number =>
  clamp(index + delta, 0, Math.max(0, length - 1));
