import type { ParticleDecor } from "./types.ts";

export interface Particle {
  /** 摆动的中心线 x。 */
  baseX: number;
  y: number;
  r: number;
  /** 下落速度,px/s。 */
  vy: number;
  phase: number;
  /** 摆动角速度,rad/s。 */
  omega: number;
  alpha: number;
}

export type Random = () => number;

const REFERENCE_AREA = 1920 * 1080;
const MIN_SCALE = 0.3;

/** 当前视口该有多少粒子:配置里的数量按面积缩放,小窗口不至于太密。 */
export function particleCount(decor: ParticleDecor, width: number, height: number): number {
  const scale = Math.min(1, Math.max(MIN_SCALE, (width * height) / REFERENCE_AREA));
  return Math.round(decor.count * scale);
}

const lerp = (range: readonly [number, number], t: number) => range[0] + (range[1] - range[0]) * t;

/** `initial` 时在整个视口里随机撒开,否则从顶部上方进场。 */
export function spawnParticle(
  decor: ParticleDecor,
  width: number,
  height: number,
  random: Random,
  initial: boolean,
): Particle {
  // 大小、速度、不透明度联动:越大越近,落得越快、越亮
  const depth = random();
  const r = lerp(decor.size, depth);
  return {
    baseX: random() * width,
    y: initial ? random() * height : -r * 2 - random() * 40,
    r,
    vy: lerp(decor.speed, depth) * (0.85 + random() * 0.3),
    phase: random() * Math.PI * 2,
    omega: 0.6 + random() * 1.2,
    alpha: lerp(decor.opacity, depth),
  };
}

/** 推进 `dt` 秒;落出底边的粒子从顶部重新进场。就地修改。 */
export function stepParticles(
  particles: Particle[],
  decor: ParticleDecor,
  width: number,
  height: number,
  dt: number,
  random: Random,
): void {
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i]!;
    p.y += p.vy * dt;
    p.phase += p.omega * dt;
    if (p.y - p.r > height) particles[i] = spawnParticle(decor, width, height, random, false);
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
  for (const p of particles) if (p.baseX > width) p.baseX = random() * width;
}

export const particleX = (p: Particle, decor: ParticleDecor): number =>
  p.baseX + Math.sin(p.phase) * decor.sway;
