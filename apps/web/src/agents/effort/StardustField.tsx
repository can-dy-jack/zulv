import { useLayoutEffect, useRef, useState } from "react";
import styles from "./EffortSliders.module.css";

const TAU = Math.PI * 2;
const HEIGHT = 96;

function paint(
  ctx: CanvasRenderingContext2D,
  width: number,
  inset: number,
  progress: number,
  phase: number,
  scatter: number,
) {
  ctx.clearRect(0, -HEIGHT / 2, width, HEIGHT);
  const center = inset + (width - 2 * inset) * progress;
  const radius = inset - 2;
  const spin = phase + progress * Math.PI;

  // Stable particle offsets make the burst reversible without storing a simulation.
  function particle(i: number, x: number, y: number, opacity: number) {
    const seed = (i * 0.414214) % 1;
    const angle = i * 2.39996;
    const spread = scatter * (0.3 + ((i * 0.754878) % 1) * 0.7);
    const dx = spread * (Math.cos(angle) * 54 + (width / 2 - x) * 0.28);
    const dy = spread * Math.sin(angle) * 42;
    const size = 0.65 + seed ** 3 * 1.1;
    ctx.globalAlpha = opacity * (0.4 + seed * 0.6) * (1 - 0.35 * scatter);
    ctx.fillRect(x + dx - size / 2, y + dy - size / 2, size, size);
  }

  // Stagger the strands of a projected helix; the front half catches more light.
  const strands = 2 + Math.round(progress * 6);
  for (let row = 0; row < strands; row++) {
    for (let x = 5 + row * 0.7; x < center - radius * 0.7; x += 2) {
      const angle = x / (radius * 0.85) + (TAU * row) / strands - spin;
      const y = Math.sin(angle) * radius * 0.57;
      const light = (0.6 + 0.4 * Math.cos(angle)) * Math.min(1, x / 42);
      particle(row * 1000 + Math.floor(x), x, y, light);
    }
  }

  ctx.lineWidth = 0.65;
  const orbits = 8 + Math.round(progress * 6);
  for (let i = 0; i < orbits; i++) {
    const theta = (Math.PI * i) / orbits;
    const tilt = theta + spin;
    const minor = radius * (0.48 + 0.36 * Math.cos(theta * 2 + spin));
    ctx.globalAlpha = (0.48 + 0.26 * progress) * (1 - scatter);
    ctx.beginPath();
    ctx.ellipse(center, 0, radius, minor, tilt, 0, TAU);
    ctx.stroke();
    for (let j = 0; j < 12; j++) {
      const angle = (TAU * j) / 12 + theta;
      const x = radius * Math.cos(angle);
      const y = minor * Math.sin(angle);
      particle(
        9000 + i * 12 + j,
        center + x * Math.cos(tilt) - y * Math.sin(tilt),
        x * Math.sin(tilt) + y * Math.cos(tilt),
        0.9,
      );
    }
  }
}

export function StardustField({
  progress,
  inset,
  moving,
  reduced,
}: {
  readonly progress: number;
  readonly inset: number;
  readonly moving: boolean;
  readonly reduced: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const phase = useRef(0);
  const previous = useRef(progress);
  const burst = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = canvas.current!;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || width === 0) return;
    ctx.setTransform(2, 0, 0, 2, 0, HEIGHT);
    ctx.strokeStyle = ctx.fillStyle = getComputedStyle(ctx.canvas).color;
  }, [width]);

  useLayoutEffect(() => {
    const ctx = canvas.current?.getContext("2d");
    if (!ctx || width === 0) return;
    let last = performance.now();
    let frame = 0;
    if (reduced || progress < 1) burst.current = null;
    else if (previous.current < 1) burst.current = last;
    previous.current = progress;

    const draw = (now: number) => {
      const elapsed =
        burst.current === null ? 1 : Math.max(0, Math.min(1, (now - burst.current) / 900));
      const scatter = Math.sin(Math.PI * elapsed);
      if (moving && !reduced) phase.current += (now - last) * (0.0006 + progress * 0.001);
      last = now;
      paint(ctx, width, inset, progress, phase.current, scatter);
      if ((moving && !reduced) || elapsed < 1) frame = requestAnimationFrame(draw);
    };
    draw(last);
    return () => cancelAnimationFrame(frame);
  }, [width, progress, inset, moving, reduced]);

  return (
    <canvas
      ref={canvas}
      aria-hidden
      className={styles.stardustField}
      width={width * 2}
      height={HEIGHT * 2}
      style={{ height: HEIGHT }}
    />
  );
}
