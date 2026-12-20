import { useEffect, useRef } from "react";
import { particleX, resizeParticles, stepParticles, type Particle } from "./particles.ts";
import type { ParticleDecor } from "./types.ts";
import styles from "./ParticleCanvas.module.css";

function drawFlake(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.lineWidth = Math.max(0.6, r * 0.28);
  ctx.beginPath();
  for (let arm = 0; arm < 3; arm++) {
    const angle = (arm * Math.PI) / 3;
    const dx = Math.cos(angle) * r;
    const dy = Math.sin(angle) * r;
    ctx.moveTo(x - dx, y - dy);
    ctx.lineTo(x + dx, y + dy);
  }
  ctx.stroke();
}

function paint(
  ctx: CanvasRenderingContext2D,
  decor: ParticleDecor,
  particles: readonly Particle[],
  width: number,
  height: number,
): void {
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = decor.color;
  ctx.strokeStyle = decor.color;
  // 半径超过范围中点的画成六瓣雪花,其余是圆点
  const flakeFrom = (decor.size[0] + decor.size[1]) / 2;
  for (const p of particles) {
    ctx.globalAlpha = p.alpha;
    const x = particleX(p, decor);
    if (decor.shape === "flake" && p.r >= flakeFrom) drawFlake(ctx, x, p.y, p.r * 1.5);
    else {
      ctx.beginPath();
      ctx.arc(x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.globalAlpha = 1;
}

/**
 * 铺满窗口的飘落粒子层(不挡鼠标)。窗口隐藏时停掉循环;系统开了"减少动画"时只画静止的一帧。
 * 参数变了就整个重建。
 */
export function ParticleCanvas({ decor }: { readonly decor: ParticleDecor }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const ctx = element?.getContext("2d");
    if (element === null || ctx === null || ctx === undefined) return;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const particles: Particle[] = [];
    let width = 0;
    let height = 0;
    let frame = 0;
    let last = 0;

    const resize = () => {
      const ratio = window.devicePixelRatio || 1;
      width = window.innerWidth;
      height = window.innerHeight;
      element.width = Math.round(width * ratio);
      element.height = Math.round(height * ratio);
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      resizeParticles(particles, decor, width, height, Math.random);
      if (motion.matches) paint(ctx, decor, particles, width, height);
    };

    const tick = (now: number) => {
      // 切回窗口后第一帧 dt 会很大,压住,免得粒子一下子跳很远
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      stepParticles(particles, decor, width, height, dt, Math.random);
      paint(ctx, decor, particles, width, height);
      frame = requestAnimationFrame(tick);
    };

    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
    };
    const sync = () => {
      stop();
      if (motion.matches) {
        paint(ctx, decor, particles, width, height);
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
  }, [decor]);

  return <canvas ref={canvas} className={styles.canvas} aria-hidden="true" />;
}
