let context: CanvasRenderingContext2D | null = null;

/** 任意 CSS 颜色(hex、rgb()、oklch()……)换成 [r, g, b](0–255);画布替我们解析,透明按黑算。 */
export function parseColor(color: string): [number, number, number] {
  context ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (context === null) return [0, 0, 0];
  context.clearRect(0, 0, 1, 1);
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** `top` 以 `amount`(0–1)的浓度盖在 `base` 上的结果,画布(VTable)不认 `color-mix()`,只能自己算。 */
export function mixColors(base: string, top: string, amount: number): string {
  const from = parseColor(base);
  const to = parseColor(top);
  const [r, g, b] = from.map((value, at) => Math.round(value + (to[at]! - value) * amount));
  return `rgb(${r}, ${g}, ${b})`;
}
