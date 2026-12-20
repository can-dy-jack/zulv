import { CRYSTAL_VARIANTS } from "./particles.ts";

const SIZE = 64;
const C = SIZE / 2;

export interface SnowSprites {
  readonly soft: HTMLCanvasElement;
  readonly bokeh: HTMLCanvasElement;
  readonly crystals: readonly HTMLCanvasElement[];
}

function make(draw: (ctx: CanvasRenderingContext2D) => void, color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d")!;
  // 先用黑色 + 透明度画出形状,再用 source-in 一次性染成目标色:颜色格式随便写,形状代码不用管色值
  draw(ctx);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, SIZE, SIZE);
  return canvas;
}

function radial(ctx: CanvasRenderingContext2D, radius: number, stops: [number, number][]): void {
  const gradient = ctx.createRadialGradient(C, C, 0, C, C, radius);
  for (const [at, alpha] of stops) gradient.addColorStop(at, `rgba(0,0,0,${alpha})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, SIZE, SIZE);
}

/** 远处的雪点:亮核 + 柔和的衰减,没有硬边。 */
const drawSoft = (ctx: CanvasRenderingContext2D) =>
  radial(ctx, C, [
    [0, 1],
    [0.35, 0.85],
    [0.7, 0.25],
    [1, 0],
  ]);

/** 近景失焦的大光斑:中间平、边缘略亮一圈,像镜头外的虚焦圆。 */
const drawBokeh = (ctx: CanvasRenderingContext2D) =>
  radial(ctx, C, [
    [0, 0.6],
    [0.55, 0.6],
    [0.85, 0.35],
    [1, 0],
  ]);

/** 六角枝状雪花,`variant` 改变枝的位置和长度,避免满屏同一个形状。 */
function drawCrystal(ctx: CanvasRenderingContext2D, variant: number): void {
  const R = C * 0.92;
  // 每种变体:[枝的位置比例, 枝长比例][]
  const branches: [number, number][][] = [
    [
      [0.42, 0.3],
      [0.68, 0.2],
    ],
    [
      [0.35, 0.22],
      [0.55, 0.32],
      [0.78, 0.16],
    ],
    [[0.55, 0.38]],
  ];
  radial(ctx, R * 0.45, [
    [0, 0.5],
    [1, 0],
  ]);
  ctx.strokeStyle = "rgba(0,0,0,1)";
  ctx.lineCap = "round";
  ctx.lineWidth = SIZE * 0.07;
  ctx.translate(C, C);
  for (let arm = 0; arm < 6; arm++) {
    ctx.save();
    ctx.rotate((arm * Math.PI) / 3);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(R, 0);
    ctx.stroke();
    ctx.lineWidth = SIZE * 0.05;
    for (const [at, length] of branches[variant % branches.length]!) {
      for (const side of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(R * at, 0);
        ctx.lineTo(
          R * at + Math.cos(Math.PI / 3) * R * length,
          side * Math.sin(Math.PI / 3) * R * length,
        );
        ctx.stroke();
      }
    }
    ctx.restore();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** 预渲染各种雪花精灵,逐帧只做 `drawImage`。`color` 变了要重建。 */
export function createSnowSprites(color: string): SnowSprites {
  return {
    soft: make(drawSoft, color),
    bokeh: make(drawBokeh, color),
    crystals: Array.from({ length: CRYSTAL_VARIANTS }, (_, variant) =>
      make((ctx) => drawCrystal(ctx, variant), color),
    ),
  };
}
