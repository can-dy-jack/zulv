/**
 * Obsidian Prism 像素矩阵 / 抖动光栅画布渲染器(移植自 RMvdesi/obsidian-prism upstream-client.js `paintDither`)。
 * 保持纯数学与 Canvas 2D API,不在模块顶层触碰 DOM/BOM,确保 SSR 与 Node 测试环境安全。
 */

export interface PrismDitherPaintOptions {
  readonly dark: boolean;
  /** 0..1 唤醒扫描进度(1 = 展开完毕)。 */
  readonly progress: number;
  /** 连续流逝时间(秒),驱动波纹干涉与闪烁。 */
  readonly timeSec: number;
  /** 0..1 强度(随思考强度提升而增加像素密度与亮度)。 */
  readonly intensity: number;
  /** 可选自定义品牌 RGB([r, g, b] 0..255),未传时使用 Prism 默认紫罗兰色谱。 */
  readonly accentRgb?: readonly [number, number, number] | undefined;
}

const CLAUDE_CELL = 28 / 6;

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);

function hash01(a: number, b: number, c: number): number {
  let h = (a | 0) * 374761393 + (b | 0) * 668265263 + (c | 0) * 1274126177;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return ((h >>> 0) % 100000) / 100000;
}

function ditherAlphaAt(x: number, w: number, col: number, row: number): number {
  const t = clamp01(x / Math.max(1, w));
  const ramp = 0.92 + 0.08 * t;
  const jitter = 0.25 + 0.75 * hash01(col, row, 7);
  return clamp01(ramp * jitter);
}

function valueNoise(
  col: number,
  row: number,
  timeSec: number,
  speed: number,
  seed: number,
): number {
  const tt = timeSec * speed + hash01(col, row, seed) * 17;
  const step = Math.floor(tt);
  const f = tt - step;
  const e = f * f * (3 - 2 * f);
  const a = hash01(col, row, (step % 997) + seed * 11);
  const b = hash01(col, row, ((step + 1) % 997) + seed * 11);
  return a + (b - a) * e;
}

const DRW: ReadonlyArray<readonly [number, number, number, number, number, number]> = Array.from(
  { length: 6 },
  (_, row) => {
    const w1 = 3 + ((hash01(0, row, 47) * 5) | 0);
    const s1 = (5 + 10 * hash01(0, row, 43)) / 6.2831853;
    const w2 = 2 + ((hash01(0, row, 61) * 4) | 0);
    return [w1, s1, hash01(0, row, 53), w2, s1 * (w2 / w1), hash01(0, row, 71)];
  },
);

let lightLutCache: string[] | null = null;
function getLightLut(): ReadonlyArray<string> {
  if (lightLutCache !== null) return lightLutCache;
  const lut: string[] = [];
  const cl = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : (v + 0.5) | 0);
  for (let i = 0; i < 256; i += 1) {
    const tv = (i >> 5) / 7;
    const ov = -40 + (((i >> 2) & 7) / 7) * 96;
    const pv = (i & 3) / 3;
    lut.push(
      `rgb(${cl(187 - 32 * tv + ov + 12 * pv, 124, 240)},${cl(
        184 - 46 * tv + (ov < 0 ? ov : ov * 1.05) + 12 * pv,
        100,
        232,
      )},${cl(206 + 4 * tv + (ov < 0 ? ov : ov * 0.65) + 8 * pv, 180, 252)})`,
    );
  }
  lightLutCache = lut;
  return lut;
}

let mergeCache: Uint8Array | null = null;
let mergeCacheKey = "";
function getMergeMap(cols: number, rows: number): Uint8Array {
  const key = `${cols}x${rows}`;
  if (mergeCache !== null && mergeCacheKey === key) return mergeCache;
  const map = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const i = r * cols + c;
      if (map[i]) continue;
      const h = hash01(c, r, 91);
      if (
        h < 0.02 &&
        c + 1 < cols &&
        r + 1 < rows &&
        !map[i + 1] &&
        !map[i + cols] &&
        !map[i + cols + 1]
      ) {
        map[i] = 1;
        map[i + 1] = 2;
        map[i + cols] = 2;
        map[i + cols + 1] = 2;
      } else if (h < 0.06 && c + 1 < cols && !map[i + 1]) {
        map[i] = 3;
        map[i + 1] = 2;
      } else if (h < 0.08 && r + 1 < rows && !map[i + cols]) {
        map[i] = 4;
        map[i + cols] = 2;
      }
    }
  }
  mergeCache = map;
  mergeCacheKey = key;
  return map;
}

/** 将 `#rrggbb` 解析为 RGB 三元组。 */
export function parseHexColorRgb(
  hex: string | undefined,
): readonly [number, number, number] | undefined {
  if (hex === undefined) return undefined;
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (match === null) return undefined;
  const n = Number.parseInt(match[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function paintPrismDither(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  options: PrismDitherPaintOptions,
): void {
  const { dark, progress, timeSec, intensity, accentRgb } = options;
  const strength = Number.isFinite(intensity) ? clamp01(intensity) : 1;
  ctx.clearRect(0, 0, w, h);
  if (strength <= 0 || w <= 0 || h <= 0) return;

  const keepRatio = strength >= 1 ? 1 : 0.25 + 0.75 * strength;
  const alphaMul = 0.45 + 0.55 * strength;

  const k = 1 - clamp01(progress);
  const s1 = Math.max(0, Math.min(1, k - 0.08));
  const s2 = Math.max(s1, Math.min(1, k + 0.18));
  const wash = ctx.createLinearGradient(0, 0, w, 0);

  if (accentRgb !== undefined) {
    const [r, g, b] = accentRgb;
    wash.addColorStop(0, `rgba(${r},${g},${b},0)`);
    wash.addColorStop(s1, `rgba(${r},${g},${b},0)`);
    wash.addColorStop(s2, `rgba(${r},${g},${b},${dark ? 0.32 : 0.45})`);
    wash.addColorStop(1, `rgba(${r},${g},${b},${dark ? 0.78 : 0.94})`);
  } else if (dark) {
    wash.addColorStop(0, "rgba(112,78,162,0)");
    wash.addColorStop(s1, "rgba(112,78,162,0)");
    wash.addColorStop(s2, "rgba(118,84,169,0.3)");
    wash.addColorStop(1, "rgba(116,84,170,0.75)");
  } else {
    wash.addColorStop(0, "rgba(142,118,192,0)");
    wash.addColorStop(s1, "rgba(142,118,192,0)");
    wash.addColorStop(s2, "rgba(142,118,192,0.45)");
    wash.addColorStop(1, "rgba(142,118,192,1)");
  }

  ctx.globalAlpha = strength;
  ctx.fillStyle = wash;
  ctx.fillRect(0, 0, w, h);

  const cell = h / 6 > 0 ? h / 6 : CLAUDE_CELL;
  const cols = Math.ceil(w / cell);
  const rows = 6;
  const front = 1 - clamp01(progress);
  const lmap = !dark ? getMergeMap(cols, rows) : null;
  const lightLut = !dark ? getLightLut() : null;
  const size = cell * 0.72;

  const mixLight = (val: number, factor: number) =>
    Math.min(255, Math.round(val + (255 - val) * factor));
  const darkBaseColor =
    accentRgb !== undefined
      ? `rgb(${mixLight(accentRgb[0], 0.52)},${mixLight(accentRgb[1], 0.52)},${mixLight(accentRgb[2], 0.52)})`
      : "rgb(208,192,246)";
  const darkHighlightColor =
    accentRgb !== undefined
      ? `rgb(${mixLight(accentRgb[0], 0.74)},${mixLight(accentRgb[1], 0.74)},${mixLight(accentRgb[2], 0.74)})`
      : "rgb(220, 204, 255)";
  const customLightTile =
    accentRgb !== undefined
      ? `rgb(${mixLight(accentRgb[0], 0.36)},${mixLight(accentRgb[1], 0.36)},${mixLight(accentRgb[2], 0.36)})`
      : null;

  for (let col = 0; col < cols; col += 1) {
    const x = col * cell;
    const t = clamp01(x / Math.max(1, w));
    const fade = clamp01((t - 0.02) / 0.48);

    for (let row = 0; row < rows; row += 1) {
      if (keepRatio < 1 && hash01(col, row, 101) > keepRatio) continue;
      const base = ditherAlphaAt(x, w, col, row) * alphaMul;
      if (base < 0.05) continue;
      const edgeJit = (hash01(col, row, 31) - 0.5) * 0.05;
      if (t < front + edgeJit) continue;

      const appear = (0.35 + 0.65 * clamp01((t - front - edgeJit) / 0.04)) * (dark ? 1 : alphaMul);
      const rw = DRW[row]!;
      let u1 = (t * rw[0] + timeSec * rw[1] + rw[2]) % 1;
      if (u1 < 0) u1 += 1;
      let u2 = (t * rw[3] + timeSec * rw[4] + rw[5]) % 1;
      if (u2 < 0) u2 += 1;

      const p1 = Math.pow(1 - u1, 2.6 + 3.4 * hash01(col, row, 17));
      const p2 = Math.pow(1 - u2, 3.4);
      const pulse = Math.max(p1, p2 * (0.55 + 0.45 * hash01(col, row, 19))) * 0.85;
      let wAmt = clamp01(pulse * (0.35 + 0.65 * t)) * (0.55 + 0.45 * hash01(col, row, 71));
      if (progress < 0.999) {
        wAmt = Math.max(
          wAmt,
          clamp01(1 - (t - front) / 0.16) * (0.55 + 0.45 * hash01(col, row, 73)),
        );
      }

      if (!dark && lmap !== null && lightLut !== null) {
        const lt = clamp01((t - 0.05) / 0.2);
        if (lt <= 0) continue;
        const mv = lmap[row * cols + col]!;
        if (mv === 2 || hash01(col, row, 95) < 0.03) continue;
        const y2 = row * cell;
        let off = (hash01(col, row, 93) - 0.42) * (22 + 66 * t);
        if (off > 0) off *= 1.1;
        const lw = cell * (mv === 3 || mv === 1 ? 2 : 1) * 0.88;
        const lh = cell * (mv === 4 || mv === 1 ? 2 : 1) * 0.88;
        const flicker = valueNoise(col, row, timeSec, 0.9, 83);
        const density = clamp01((t - 0.12) / 0.35);
        const presence = density > 0.9 ? 1 : clamp01((0.2 + 0.8 * density - flicker) / 0.2);
        if (presence <= 0.01) continue;
        const lAlpha = clamp01(
          lt *
            appear *
            presence *
            (0.7 + 0.3 * (1 - flicker)) *
            (0.85 + 0.15 * hash01(col, row, 29)),
        );
        ctx.globalAlpha = lAlpha;
        ctx.fillStyle =
          customLightTile ??
          lightLut[
            (Math.min(7, (t * 7.99) | 0) << 5) |
              (Math.max(0, Math.min(7, (((off + 40) / 96) * 7.99) | 0)) << 2) |
              Math.min(3, (pulse * 3.99) | 0)
          ]!;
        ctx.fillRect(x + 0.5, y2 + 0.5, lw, lh);
        if (wAmt > 0.03) {
          ctx.globalAlpha = Math.min(1, (lAlpha / alphaMul) * (0.12 + 0.88 * wAmt));
          ctx.fillStyle = "rgb(247,243,255)";
          const ins = lw * 0.14;
          ctx.fillRect(x + 0.5 + ins, y2 + 0.5 + ins, lw - ins * 2, lh - ins * 2);
        }
        continue;
      }

      const flick = valueNoise(col, row, timeSec, 1.5, 5);
      const gap = 0.6 + 0.4 * clamp01((flick - (1 - fade) * 0.5) / 0.3);
      const vis = clamp01((t - 0.2) / 0.18);
      const baseAlpha = 0.04 + 0.96 * vis + 0.06 * clamp01((flick - 0.5) / 0.5) * (1 - vis);
      const gridAlpha = clamp01(
        base * baseAlpha * gap * appear * 1.15 * (0.9 + 0.1 * hash01(col, row, 29)),
      );
      if (gridAlpha < 0.008) continue;

      const y = row * cell;
      ctx.globalAlpha = Math.min(1, gridAlpha * 0.55);
      ctx.fillStyle = darkBaseColor;
      ctx.fillRect(x + 0.5, y + 0.5, size, size);
      if (wAmt > 0.03) {
        ctx.globalAlpha = Math.min(1, (gridAlpha / alphaMul) * (0.1 + 0.72 * wAmt));
        ctx.fillStyle = darkHighlightColor;
        ctx.fillRect(x + 0.5, y + 0.5, size, size);
      }
    }
  }
  ctx.globalAlpha = 1;
}
