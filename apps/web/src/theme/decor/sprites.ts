import type { ParticleKind } from "./particles.ts";
import type { ParticleDecor } from "./types.ts";

const SIZE = 64;
const C = SIZE / 2;

export type Sprites = Readonly<Record<ParticleKind, readonly HTMLCanvasElement[]>>;

function blank(): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  return [canvas, canvas.getContext("2d")!];
}

/** 先用黑色 + 透明度画出形状,再用 source-in 一次性染成目标色:颜色格式随便写,形状代码不用管色值。 */
function tinted(draw: (ctx: CanvasRenderingContext2D) => void, color: string): HTMLCanvasElement {
  const [canvas, ctx] = blank();
  draw(ctx);
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, SIZE, SIZE);
  return canvas;
}

function colored(draw: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const [canvas, ctx] = blank();
  draw(ctx);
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

/*
 * 春节的粒子用固定的大红和金,不跟主题走(强调色换成别的颜色就不吉利了),所以不走 `tinted`。
 */
const CONFETTI_COLORS = ["#e11d2a", "#c1121f", "#ffd24a", "#f5a524"] as const;

/** 一片红或金的纸屑,中间一道浅色折痕。 */
function drawConfetti(ctx: CanvasRenderingContext2D, variant: number): void {
  const w = 30;
  const h = 46;
  ctx.fillStyle = CONFETTI_COLORS[variant % CONFETTI_COLORS.length]!;
  ctx.beginPath();
  ctx.roundRect(C - w / 2, C - h / 2, w, h, 3);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.28)";
  ctx.fillRect(C - w / 2, C - 1.5, w, 3);
}

/** 圆形方孔的金币(铜钱):深边、浅高光、方孔镂空。 */
function drawCoin(ctx: CanvasRenderingContext2D): void {
  const R = C * 0.92;
  const gradient = ctx.createRadialGradient(C - 8, C - 8, 2, C, C, R);
  gradient.addColorStop(0, "#ffe58a");
  gradient.addColorStop(0.7, "#f5c032");
  gradient.addColorStop(1, "#c98a14");
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(C, C, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = "#b97a10";
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.arc(C, C, R * 0.78, 0, Math.PI * 2);
  ctx.stroke();
  const hole = 15;
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillRect(C - hole / 2, C - hole / 2, hole, hole);
  ctx.globalCompositeOperation = "source-atop";
  ctx.lineWidth = 2.4;
  ctx.strokeRect(C - hole / 2, C - hole / 2, hole, hole);
  ctx.globalCompositeOperation = "source-over";
}

const PETAL_COLORS = [
  ["#ff8a94", "#d92d3a"],
  ["#ff6f7d", "#b81d2e"],
] as const;

/** 梅花瓣:顶端有一道小缺口的圆润花瓣,由浅到深的红。 */
function drawPetal(ctx: CanvasRenderingContext2D, variant: number): void {
  const [light, dark] = PETAL_COLORS[variant % PETAL_COLORS.length]!;
  const gradient = ctx.createLinearGradient(C, 6, C, 58);
  gradient.addColorStop(0, light);
  gradient.addColorStop(1, dark);
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.moveTo(C, 58);
  ctx.bezierCurveTo(8, 46, 6, 18, 25, 8);
  ctx.quadraticCurveTo(C, 15, 39, 8);
  ctx.bezierCurveTo(58, 18, 56, 46, C, 58);
  ctx.fill();
}

/** 水墨竹叶:细长微弯的披针形,按变体呈现浓、中、淡三层墨韵,再交由 tinted 随明暗染色。 */
function drawBambooLeaf(ctx: CanvasRenderingContext2D, variant: number): void {
  const styles = [
    { bend: 6, width: 8.5, baseAlpha: 0.92, tipAlpha: 0.42 },
    { bend: -5, width: 7.2, baseAlpha: 0.72, tipAlpha: 0.28 },
    { bend: 3, width: 6.2, baseAlpha: 0.56, tipAlpha: 0.22 },
  ] as const;
  const spec = styles[variant % styles.length]!;
  const gradient = ctx.createLinearGradient(C, 6, C, 58);
  gradient.addColorStop(0, `rgba(0,0,0,${spec.baseAlpha})`);
  gradient.addColorStop(0.65, `rgba(0,0,0,${(spec.baseAlpha + spec.tipAlpha) * 0.55})`);
  gradient.addColorStop(1, `rgba(0,0,0,${spec.tipAlpha})`);
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.moveTo(C - 1.5, 58);
  ctx.quadraticCurveTo(C - spec.width + spec.bend * 0.5, 34, C + spec.bend * 0.4, 6);
  ctx.quadraticCurveTo(C + spec.width + spec.bend * 0.35, 32, C + 1.2, 58);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = `rgba(0,0,0,${spec.baseAlpha * 0.35})`;
  ctx.lineWidth = 1.2;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(C, 56);
  ctx.quadraticCurveTo(C + spec.bend * 0.35, 33, C + spec.bend * 0.4, 12);
  ctx.stroke();
}

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));

/**
 * 预渲染某种形状要用的精灵,逐帧只做 `drawImage`;用不到的类型是空数组。
 * `color` 给 dot / flake / bamboo-leaf 用,颜色变了要重建。
 */
export function createSprites(shape: ParticleDecor["shape"], color: string): Sprites {
  const none: HTMLCanvasElement[] = [];
  const sprites = {
    soft: none,
    crystal: none,
    bokeh: none,
    confetti: none,
    coin: none,
    petal: none,
    "bamboo-leaf": none,
  };
  if (shape === "dot") return { ...sprites, soft: [tinted(drawSoft, color)] };
  if (shape === "flake")
    return {
      ...sprites,
      soft: [tinted(drawSoft, color)],
      bokeh: [tinted(drawBokeh, color)],
      crystal: times(3, (variant) => tinted((ctx) => drawCrystal(ctx, variant), color)),
    };
  if (shape === "bamboo-leaf")
    return {
      ...sprites,
      "bamboo-leaf": times(3, (variant) => tinted((ctx) => drawBambooLeaf(ctx, variant), color)),
    };
  if (shape === "confetti")
    return {
      ...sprites,
      confetti: times(4, (variant) => colored((ctx) => drawConfetti(ctx, variant))),
    };
  if (shape === "coin") return { ...sprites, coin: [colored(drawCoin)] };
  return { ...sprites, petal: times(2, (variant) => colored((ctx) => drawPetal(ctx, variant))) };
}
