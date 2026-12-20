import { useEffect, useRef } from "react";
import { drawRadius, resizeParticles, stepParticles, TUMBLES, type Particle } from "./particles.ts";
import { createSprites, type Sprites } from "./sprites.ts";
import type { ColorScheme } from "../tokens.ts";
import type { ParticleDecor } from "./types.ts";
import styles from "./ParticleCanvas.module.css";

function paint(
  ctx: CanvasRenderingContext2D,
  sprites: Sprites,
  particles: readonly Particle[],
  ratio: number,
  width: number,
  height: number,
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width * ratio, height * ratio);
  for (const p of particles) {
    const list = sprites[p.kind];
    const sprite = list[p.variant % list.length]!;
    const radius = drawRadius(p);
    // 翻面:横向压扁(留一点厚度,免得侧过去时整个消失)
    const flat = TUMBLES.has(p.kind) ? Math.max(0.12, Math.abs(Math.cos(p.flip))) : 1;
    const cos = Math.cos(p.rot) * ratio;
    const sin = Math.sin(p.rot) * ratio;
    ctx.globalAlpha = p.alpha;
    ctx.setTransform(cos * flat, sin * flat, -sin, cos, p.x * ratio, p.y * ratio);
    ctx.drawImage(sprite, -radius, -radius, radius * 2, radius * 2);
  }
  ctx.globalAlpha = 1;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/**
 * 铺满窗口的飘落粒子层(不挡鼠标)。窗口隐藏时停掉循环;系统开了"减少动画"时只画静止的一帧。
 * 参数变了就整个重建。
 */
export function ParticleCanvas({
  decor,
  scheme,
}: {
  readonly decor: ParticleDecor;
  readonly scheme: ColorScheme;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const color = decor.color?.[scheme] ?? "#ffffff";

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (element === null || ctx === null || ctx === undefined) return;
    ctx.imageSmoothingQuality = "high";
    const sprites = createSprites(decor.shape, color);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const particles: Particle[] = [];
    let width = 0;
    let height = 0;
    let ratio = 1;
    let frame = 0;
    let last = 0;
    let time = 0;

    const draw = () => paint(ctx, sprites, particles, ratio, width, height);

    const resize = () => {
      ratio = window.devicePixelRatio || 1;
      width = window.innerWidth;
      height = window.innerHeight;
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      ctx.imageSmoothingQuality = "high";
      resizeParticles(particles, decor, width, height, Math.random);
      if (motion.matches) draw();
    };

    const tick = (now: number) => {
      // 切回窗口后第一帧 dt 会很大,压住,免得粒子一下子跳很远
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      time += dt;
      stepParticles(particles, decor, width, height, dt, Math.random, time);
      draw();
      frame = requestAnimationFrame(tick);
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const sync = () => {
      stop();
      if (motion.matches) {
        draw();
        return;
      }
      if (document.hidden) return;
      last = performance.now();
      frame = requestAnimationFrame(tick);
    };

    resize();
    sync();
    window.addEventListener("resize", resize);
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    return () => {
      stop();
      window.removeEventListener("resize", resize);
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
    };
  }, [decor, color]);

  return <canvas ref={canvas} className={styles.canvas} aria-hidden="true" />;
}
