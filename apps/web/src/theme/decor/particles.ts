import type { ParticleDecor } from "./types.ts";

/**
 * soft:远处的小雪点;crystal:中景清晰的六角雪花;bokeh:近景失焦的大光斑;
 * confetti / coin / petal / bamboo-leaf:红金纸屑、金币、梅花瓣、水墨竹叶(会翻跟头)。
 */
export type ParticleKind =
  | "soft"
  | "crystal"
  | "bokeh"
  | "confetti"
  | "coin"
  | "petal"
  | "bamboo-leaf";

/** 会翻转的类型:绕垂直轴翻面(横向缩放)+ 平面内乱转。 */
export const TUMBLES: ReadonlySet<ParticleKind> = new Set([
  "confetti",
  "coin",
  "petal",
  "bamboo-leaf",
]);

/** `variant` 的取值上限;绘制时对该类型的精灵数量取模。 */
const VARIANT_RANGE = 12;

export interface Particle {
  x: number;
  y: number;
  /** 景深半径,px(不是最终绘制大小,绘制大小见 `drawRadius`)。 */
  r: number;
  /** 下落速度,px/s。 */
  vy: number;
  /** 摆动相位和角速度(rad/s):大的粒子摆得慢。 */
  phase: number;
  omega: number;
  /** 受风影响的程度,越近越大。 */
  drift: number;
  rot: number;
  /** 自转角速度,rad/s。 */
  spin: number;
  /** 翻面相位和角速度(只有会翻转的类型用)。 */
  flip: number;
  flipSpeed: number;
  alpha: number;
  kind: ParticleKind;
  variant: number;
}

export type Random = () => number;

const REFERENCE_AREA = 1920 * 1080;
const MIN_SCALE = 0.3;
/** 越界多远才回绕,免得粒子在边缘一闪而过。 */
const WRAP_MARGIN = 40;

const DRAW_SCALE: Readonly<Record<ParticleKind, number>> = {
  soft: 1.6,
  crystal: 2.4,
  bokeh: 2.6,
  confetti: 1.6,
  coin: 2.4,
  petal: 2.2,
  "bamboo-leaf": 2.8,
};

/** 精灵该画多大(半径,px)。 */
export const drawRadius = (p: Particle): number => p.r * DRAW_SCALE[p.kind];

/** 当前视口该有多少粒子:配置里的数量按面积缩放,小窗口不至于太密。 */
export function particleCount(decor: ParticleDecor, width: number, height: number): number {
  const scale = Math.min(1, Math.max(MIN_SCALE, (width * height) / REFERENCE_AREA));
  return Math.round(decor.count * scale);
}

const lerp = (range: readonly [number, number], t: number) => range[0] + (range[1] - range[0]) * t;

/**
 * 全局的风,px/s:两个慢速正弦叠成时强时弱、偶尔反向的阵风。
 * 纯函数,同一时刻所有粒子吹向一致,所以看起来是一阵风而不是各飘各的。
 */
export function windAt(decor: ParticleDecor, time: number): number {
  const strength = decor.wind ?? 0;
  return strength * (0.65 * Math.sin(time * 0.21) + 0.35 * Math.sin(time * 0.57 + 1.3));
}

function kindFor(decor: ParticleDecor, depth: number): ParticleKind {
  if (decor.shape === "dot") return "soft";
  if (decor.shape !== "flake") return decor.shape;
  if (depth > 0.92) return "bokeh";
  return depth > 0.35 ? "crystal" : "soft";
}

/** `initial` 时在整个视口里随机撒开,否则从顶部上方进场。 */
export function spawnParticle(
  decor: ParticleDecor,
  width: number,
  height: number,
  random: Random,
  initial: boolean,
): Particle {
  // 小而远的占多数、大而近的少:取平方让深度偏向 0。大小、速度、不透明度随深度联动。
  const depth = random() ** 2;
  const kind = kindFor(decor, depth);
  const r = lerp(decor.size, depth);
  const tumbles = TUMBLES.has(kind);
  return {
    x: random() * width,
    y: initial ? random() * height : -r * 3 - random() * 40,
    r,
    vy: lerp(decor.speed, depth) * (0.85 + random() * 0.3),
    phase: random() * Math.PI * 2,
    omega: (0.7 + random() * 1.3) * (1.15 - depth * 0.5),
    drift: 0.35 + depth * 0.65,
    rot: random() * Math.PI * 2,
    spin: kind === "crystal" ? (random() - 0.5) * 1.4 : tumbles ? (random() - 0.5) * 3 : 0,
    flip: random() * Math.PI * 2,
    flipSpeed: tumbles ? 2 + random() * 4 : 0,
    // 失焦的光斑本来就虚,压低一点才不抢眼
    alpha: lerp(decor.opacity, depth) * (kind === "bokeh" ? 0.4 : 1),
    kind,
    variant: Math.floor(random() * VARIANT_RANGE),
  };
}

/**
 * 推进 `dt` 秒(`time` 是累计秒数,用来算风);落出底边的粒子从顶部重新进场。就地修改。
 * 横向 = 风 + 摆动速度(位置的正弦摆动求导),下落速度随摆动轻微起伏,模拟飘落时的忽快忽慢。
 */
export function stepParticles(
  particles: Particle[],
  decor: ParticleDecor,
  width: number,
  height: number,
  dt: number,
  random: Random,
  time: number,
): void {
  const wind = windAt(decor, time);
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!;
    p.phase += p.omega * dt;
    p.x += (wind * p.drift + Math.cos(p.phase) * decor.sway * p.omega) * dt;
    p.y += p.vy * (1 + 0.14 * Math.sin(p.phase * 1.7 + p.rot)) * dt;
    p.rot += p.spin * dt;
    p.flip += p.flipSpeed * dt;
    if (p.x < -WRAP_MARGIN) p.x += width + WRAP_MARGIN * 2;
    else if (p.x > width + WRAP_MARGIN) p.x -= width + WRAP_MARGIN * 2;
    if (p.y - drawRadius(p) > height)
      particles[i] = spawnParticle(decor, width, height, random, false);
  }
}

/** 数量调整到 `target`(窗口大小变了):多的丢掉,少的补在视口里。 */
export function resizeParticles(
  particles: Particle[],
  decor: ParticleDecor,
  width: number,
  height: number,
  random: Random,
): void {
  const target = particleCount(decor, width, height);
  if (particles.length > target) particles.length = target;
  while (particles.length < target)
    particles.push(spawnParticle(decor, width, height, random, true));
  for (const p of particles) if (p.x > width) p.x = random() * width;
}

const FIXED_SWATCH = { confetti: "#e11d2a", coin: "#f5c542", petal: "#e0303c" } as const;

/** 粒子的代表色(设置里的预览用):支持明暗配置的形状取配置色,其余形状取自带的固定色。 */
export function particleSwatch(decor: ParticleDecor, scheme: "light" | "dark"): string {
  if (decor.shape === "dot" || decor.shape === "flake" || decor.shape === "bamboo-leaf")
    return decor.color?.[scheme] ?? "#ffffff";
  return FIXED_SWATCH[decor.shape];
}
