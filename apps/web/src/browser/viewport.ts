/**
 * 视口模拟:把网页的视口固定成一个尺寸(CSS 像素),面板放不下就整体缩小(只是显示缩小,页面里
 * `innerWidth`、媒体查询看到的仍是这个尺寸)。纯函数,方便测试;接线在 browserStore.ts。
 */

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

export interface DevicePreset extends Viewport {
  readonly id: string;
  /** 设备名是专有名词,不翻译。 */
  readonly name: string;
}

export const MIN_VIEWPORT = 100;
export const MAX_VIEWPORT = 4000;

/** 竖屏尺寸(手机、平板)和常见的笔记本/桌面尺寸。 */
export const DEVICE_PRESETS: ReadonlyArray<DevicePreset> = [
  { id: "iphone-se", name: "iPhone SE", width: 375, height: 667 },
  { id: "iphone-15-pro", name: "iPhone 15 Pro", width: 393, height: 852 },
  { id: "pixel-8", name: "Pixel 8", width: 412, height: 915 },
  { id: "ipad-mini", name: "iPad mini", width: 768, height: 1024 },
  { id: "ipad-pro-11", name: "iPad Pro 11″", width: 834, height: 1194 },
  { id: "laptop", name: "1280 × 800", width: 1280, height: 800 },
  { id: "desktop", name: "1920 × 1080", width: 1920, height: 1080 },
];

const clampSide = (value: number): number =>
  Math.min(MAX_VIEWPORT, Math.max(MIN_VIEWPORT, Math.round(value)));

/** 取整并限制在合理范围内;不是有限数字返回 null。 */
export function clampViewport(width: number, height: number): Viewport | null {
  if (!Number.isFinite(width) || !Number.isFinite(height)) return null;
  return { width: clampSide(width), height: clampSide(height) };
}

export const rotateViewport = ({ width, height }: Viewport): Viewport => ({
  width: height,
  height: width,
});

export const sameViewport = (a: Viewport | null, b: Viewport | null): boolean =>
  a === b || (a !== null && b !== null && a.width === b.width && a.height === b.height);

/** 这个尺寸是哪个预设(横竖屏都算);自定义尺寸是 null。 */
export function matchPreset(viewport: Viewport): DevicePreset | null {
  return (
    DEVICE_PRESETS.find(
      (preset) => sameViewport(preset, viewport) || sameViewport(rotateViewport(preset), viewport),
    ) ?? null
  );
}

export interface ViewportLayout {
  /** 网页视口的尺寸(CSS 像素)。 */
  readonly width: number;
  readonly height: number;
  /** 显示缩放,1 是原大小。 */
  readonly scale: number;
  /** 缩放后的网页左上角相对可用区域左上角的偏移(居中)。 */
  readonly left: number;
  readonly top: number;
}

/** 摆放时和面板边缘留的空隙。 */
export const VIEWPORT_MARGIN = 12;
const MIN_SCALE = 0.1;

/** 在 `area` 里居中摆下 `viewport`:放不下就等比缩小,放得下不放大。 */
export function fitViewport(
  area: Viewport,
  viewport: Viewport,
  margin: number = VIEWPORT_MARGIN,
): ViewportLayout {
  const fit = Math.min(
    (area.width - margin * 2) / viewport.width,
    (area.height - margin * 2) / viewport.height,
  );
  const scale = Math.max(MIN_SCALE, Math.min(1, fit));
  return {
    width: viewport.width,
    height: viewport.height,
    scale,
    left: (area.width - viewport.width * scale) / 2,
    top: (area.height - viewport.height * scale) / 2,
  };
}
