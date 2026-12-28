/**
 * 熊猫吉祥物的纯状态机与轻量物理计算(不依赖 DOM / React,便于单测)。
 *
 * 视觉层只需要消费 `resolvePandaPose` 得到的姿态、物理帧算出的位置/倾斜/缩放、
 * 以及 `computeEyeOffset` 算出的瞳孔偏移。
 */

/** 对话/Agent 侧传给吉祥物的实时状态。 */
export type MascotAgentActivity =
  | "idle"
  | "thinking"
  | "working"
  | "waiting"
  | "celebrate"
  | "error";

/** 松手后飞向落脚点的方式。 */
export type ReturnMode = "parachute" | "copter" | "crawl" | "spring";

/**
 * 熊猫待着的地方:输入框顶边(`ratio` 是从左到右的位置 0–1,null 是默认的右上角),
 * 或者抱着侧栏的"新建对话"按钮。
 */
export type MascotSpot =
  | { readonly kind: "composer"; readonly ratio: number | null }
  | { readonly kind: "new-thread" };

/** 闲置时随机轮换的微动作。 */
export type IdleMicroAction = "none" | "munch" | "peek" | "ear-wiggle";

/** 点击/右键菜单等触发的短暂交互反应。 */
export type ReactionKind = "poke" | "shy" | "wave" | "dizzy" | "munch";

/** 渲染层实际展示的姿态(表情 + 肢体 + 道具)。 */
export type PandaPose =
  | "idle"
  | "munch"
  | "peek"
  | "ear-wiggle"
  | "sleep"
  | "wave"
  | "poke"
  | "shy"
  | "thinking"
  | "working"
  | "waiting"
  | "celebrate"
  | "error"
  | "grabbed"
  | "dizzy"
  | "parachute"
  | "copter"
  | "crawl"
  | "spring"
  | "land"
  | "hug";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export interface FlightState {
  readonly mode: ReturnMode;
  readonly start: Point;
  readonly pos: Point;
  readonly vel: Point;
  readonly elapsed: number;
  readonly duration: number;
  readonly tilt: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly done: boolean;
}

export interface LandingTransform {
  readonly scaleX: number;
  readonly scaleY: number;
  readonly offsetY: number;
}

/** 指针移动超过这个距离才从"摸头点击"进入"拎起拖拽"。 */
export const DRAG_THRESHOLD_PX = 5;
/** 高于锚点多少像素松手时撑开小降落伞。 */
export const PARACHUTE_DY_THRESHOLD = -44;
/** 低于锚点多少像素松手时弹出竹蜻蜓飞回。 */
export const COPTER_DY_THRESHOLD = 36;
/** 近似同高度但横向偏离超过多少像素时爬回去。 */
export const CRAWL_DX_THRESHOLD = 56;
/** 爬行速度(像素/秒);路太远时加快,最多爬 `CRAWL_MAX_SECONDS`。 */
export const CRAWL_SPEED = 90;
export const CRAWL_MAX_SECONDS = 4.5;
/** 熊猫命中框的尺寸。 */
export const MASCOT_SIZE: Size = { width: 52, height: 46 };
/** 脚底压进输入框顶边的像素,和 `.anchor` 的 `bottom` 一致。 */
const LEDGE_OVERLAP = 3;
/** 默认位置离输入框右边的距离,和 `.anchor` 的 `right` 一致。 */
const HOME_RIGHT = 18;
/** 抱按钮时按钮中心在命中框里的纵坐标,和 `.anchor[data-perch]` 的 `top` 一致。 */
const PERCH_CENTER_Y = 38.5;
/** 松手时离按钮这么近就算抱上了。 */
const PERCH_REACH = 22;
/** 落地弹性形变的时长(毫秒)。 */
export const LANDING_DURATION_MS = 320;
/** 触发"被戳害羞"所需的短时间连点次数与窗口(毫秒)。 */
export const POKE_COMBO_COUNT = 4;
export const POKE_COMBO_WINDOW_MS = 2400;
/** 无任何操作多久后打盹(毫秒)。 */
export const SLEEP_IDLE_MS = 45_000;

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 限制拖拽坐标留在视口内(四周各留一点边距,防止拖丢)。 */
export function clampToViewport(pos: Point, mascot: Size, viewport: Size, margin = 8): Point {
  const maxX = Math.max(margin, viewport.width - mascot.width - margin);
  const maxY = Math.max(margin, viewport.height - mascot.height - margin);
  return {
    x: clamp(pos.x, margin, maxX),
    y: clamp(pos.y, margin, maxY),
  };
}

/** 解析存过的落脚点;坏数据回默认位置。 */
export function parseMascotSpot(value: unknown): MascotSpot {
  const raw = (typeof value === "object" && value !== null ? value : {}) as {
    kind?: unknown;
    ratio?: unknown;
  };
  if (raw.kind === "new-thread") return { kind: "new-thread" };
  const ratio =
    typeof raw.ratio === "number" && Number.isFinite(raw.ratio) ? clamp(raw.ratio, 0, 1) : null;
  return { kind: "composer", ratio };
}

/** 停在输入框顶边时命中框的左上角。 */
export function ledgePoint(ledge: Box, ratio: number | null): Point {
  const span = ledge.width - MASCOT_SIZE.width;
  return {
    x: ledge.left + (ratio === null ? span - HOME_RIGHT : span * ratio),
    y: ledge.top + LEDGE_OVERLAP - MASCOT_SIZE.height,
  };
}

/** 抱着按钮时命中框的左上角。 */
export function perchPoint(button: Box): Point {
  return {
    x: button.left + button.width / 2 - MASCOT_SIZE.width / 2,
    y: button.top + button.height / 2 - PERCH_CENTER_Y,
  };
}

/** 在 `pos` 松手能落在哪;null 表示哪儿也没落上,要回默认位置。 */
export function resolveDrop(
  pos: Point,
  targets: { readonly ledge: Box | null; readonly button: Box | null },
): MascotSpot | null {
  const center = { x: pos.x + MASCOT_SIZE.width / 2, y: pos.y + MASCOT_SIZE.height / 2 };
  const { button, ledge } = targets;
  if (
    button !== null &&
    center.x >= button.left - PERCH_REACH &&
    center.x <= button.left + button.width + PERCH_REACH &&
    center.y >= button.top - PERCH_REACH &&
    center.y <= button.top + button.height + PERCH_REACH
  )
    return { kind: "new-thread" };
  if (ledge === null || center.x < ledge.left || center.x > ledge.left + ledge.width) return null;
  const dy = pos.y - ledgePoint(ledge, 0).y;
  if (dy < PARACHUTE_DY_THRESHOLD || dy > COPTER_DY_THRESHOLD) return null;
  const span = Math.max(1, ledge.width - MASCOT_SIZE.width);
  return { kind: "composer", ratio: clamp((pos.x - ledge.left) / span, 0, 1) };
}

/** 根据释放点相对落脚点的位移决定演出:上方降落伞、下方竹蜻蜓、远处横爬、近处回弹。 */
export function pickReturnMode(pos: Point, anchor: Point): ReturnMode {
  const dx = pos.x - anchor.x;
  const dy = pos.y - anchor.y;
  if (dy < PARACHUTE_DY_THRESHOLD) return "parachute";
  if (dy > COPTER_DY_THRESHOLD) return "copter";
  if (Math.abs(dx) > CRAWL_DX_THRESHOLD) return "crawl";
  return "spring";
}

/** 拖拽中按水平速度计算身体倾斜角:向右拉时身体下摆向左滞后,对应顺时针正角度。 */
export function dragTiltFromVelocity(vx: number): number {
  return clamp(vx * 0.032, -26, 26);
}

/** 初始化一次松手后的归位飞行状态。 */
export function beginFlight(pos: Point, anchor: Point, vel: Point): FlightState {
  const mode = pickReturnMode(pos, anchor);
  const dist = Math.hypot(pos.x - anchor.x, pos.y - anchor.y);
  const duration =
    mode === "crawl" ? clamp(Math.abs(anchor.x - pos.x) / CRAWL_SPEED, 0.5, CRAWL_MAX_SECONDS) : 0;
  return {
    mode,
    start: pos,
    pos,
    vel: {
      x: clamp(vel.x, -420, 420),
      y: clamp(vel.y, -420, 420),
    },
    elapsed: 0,
    duration,
    tilt: 0,
    scaleX: 1,
    scaleY: 1,
    done: dist < 2,
  };
}

/** 推进一帧归位物理(`dt` 单位秒,调用方应钳制在 <= 0.05 避免切后台回来瞬移)。 */
export function stepFlight(state: FlightState, anchor: Point, rawDt: number): FlightState {
  if (state.done) return state;
  const dt = clamp(rawDt, 0.001, 0.05);
  const elapsed = state.elapsed + dt;

  if (state.mode === "parachute") {
    const remainingY = anchor.y - state.pos.y;
    const dx = anchor.x - state.pos.x;
    // 临近落点前轻微减速,落地更轻盈
    const speedY = remainingY > 22 ? 132 : Math.max(46, remainingY * 4.8);
    const nextY = remainingY <= 0 ? anchor.y : Math.min(anchor.y, state.pos.y + speedY * dt);
    const heightSpan = Math.max(1, anchor.y - state.start.y);
    const swayRatio = clamp((anchor.y - nextY) / heightSpan, 0, 1);
    const swayForce = Math.sin(elapsed * 4.5) * 42 * swayRatio;
    const nextX = state.pos.x + dx * Math.min(1, 4.2 * dt) + swayForce * dt;
    const tilt = -Math.cos(elapsed * 4.5) * 12 * swayRatio;
    const arrived = Math.abs(anchor.y - nextY) <= 1.5 && Math.abs(anchor.x - nextX) <= 3;
    if (arrived || elapsed > 5) {
      return {
        ...state,
        pos: anchor,
        vel: { x: 0, y: 0 },
        elapsed,
        tilt: 0,
        scaleX: 1,
        scaleY: 1,
        done: true,
      };
    }
    return {
      ...state,
      pos: { x: nextX, y: nextY },
      vel: { x: (nextX - state.pos.x) / dt, y: (nextY - state.pos.y) / dt },
      elapsed,
      tilt,
      scaleX: 1,
      scaleY: 1,
      done: false,
    };
  }

  if (state.mode === "copter") {
    const dx = anchor.x - state.pos.x;
    const dy = anchor.y - state.pos.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 2.5 || elapsed > 4) {
      return {
        ...state,
        pos: anchor,
        vel: { x: 0, y: 0 },
        elapsed,
        tilt: 0,
        scaleX: 1,
        scaleY: 1,
        done: true,
      };
    }
    // 先起飞加速,靠近落点时收速
    const ramp = clamp(elapsed / 0.18, 0.35, 1);
    const speed = Math.min(265 * ramp, Math.max(70, dist * 6.5));
    const step = Math.min(dist, speed * dt);
    const nextX = state.pos.x + (dx / dist) * step;
    const nextY = state.pos.y + (dy / dist) * step;
    const tilt = clamp((dx / dist) * 14, -14, 14);
    return {
      ...state,
      pos: { x: nextX, y: nextY },
      vel: { x: (nextX - state.pos.x) / dt, y: (nextY - state.pos.y) / dt },
      elapsed,
      tilt,
      scaleX: 0.96,
      scaleY: 1.05,
      done: false,
    };
  }

  if (state.mode === "crawl") {
    const dx = anchor.x - state.pos.x;
    const speed = Math.abs(anchor.x - state.start.x) / Math.max(0.1, state.duration);
    const step = Math.min(Math.abs(dx), speed * dt);
    const nextX = state.pos.x + Math.sign(dx) * step;
    // 先很快落到落脚点的高度,然后贴着这条线爬
    const nextY = state.pos.y + (anchor.y - state.pos.y) * Math.min(1, 10 * dt);
    const arrived = Math.abs(anchor.x - nextX) <= 1.5 && Math.abs(anchor.y - nextY) <= 1.5;
    if (arrived || elapsed > state.duration + 1) {
      return {
        ...state,
        pos: anchor,
        vel: { x: 0, y: 0 },
        elapsed,
        tilt: 0,
        scaleX: 1,
        scaleY: 1,
        done: true,
      };
    }
    return {
      ...state,
      pos: { x: nextX, y: nextY },
      vel: { x: 0, y: 0 },
      elapsed,
      tilt: 0,
      scaleX: 1,
      scaleY: 1,
      done: false,
    };
  }

  // spring: 2D 欠阻尼弹簧拉回锚点
  const stiffness = 230;
  const damping = 18;
  const ax = (anchor.x - state.pos.x) * stiffness - state.vel.x * damping;
  const ay = (anchor.y - state.pos.y) * stiffness - state.vel.y * damping;
  const vx = state.vel.x + ax * dt;
  const vy = state.vel.y + ay * dt;
  const nextX = state.pos.x + vx * dt;
  const nextY = state.pos.y + vy * dt;
  const dist = Math.hypot(anchor.x - nextX, anchor.y - nextY);
  const speed = Math.hypot(vx, vy);
  if ((dist < 1.5 && speed < 14) || elapsed > 1.3) {
    return {
      ...state,
      pos: anchor,
      vel: { x: 0, y: 0 },
      elapsed,
      tilt: 0,
      scaleX: 1,
      scaleY: 1,
      done: true,
    };
  }
  return {
    ...state,
    pos: { x: nextX, y: nextY },
    vel: { x: vx, y: vy },
    elapsed,
    tilt: clamp(vx * 0.025, -18, 18),
    scaleX: 1,
    scaleY: 1,
    done: false,
  };
}

/** 落地瞬间的挤压-回弹曲线(`progress` ∈ [0, 1])。 */
export function evalLandingTransform(progress: number): LandingTransform {
  const t = clamp(progress, 0, 1);
  const ease = (u: number) => 0.5 - 0.5 * Math.cos(Math.PI * u);
  if (t < 0.3) {
    const k = ease(t / 0.3);
    return {
      scaleX: 1 + 0.22 * k,
      scaleY: 1 - 0.22 * k,
      offsetY: 3.5 * k,
    };
  }
  if (t < 0.64) {
    const k = ease((t - 0.3) / 0.34);
    return {
      scaleX: 1.22 + (0.92 - 1.22) * k,
      scaleY: 0.78 + (1.1 - 0.78) * k,
      offsetY: 3.5 + (-2.2 - 3.5) * k,
    };
  }
  const k = ease((t - 0.64) / 0.36);
  return {
    scaleX: 0.92 + (1 - 0.92) * k,
    scaleY: 1.1 + (1 - 1.1) * k,
    offsetY: -2.2 * (1 - k),
  };
}

/** 根据光标相对熊猫双眼中心的位移计算平滑钳制的瞳孔偏移(SVG 坐标系像素)。 */
export function computeEyeOffset(pointer: Point, eyeCenter: Point): Point {
  const dx = pointer.x - eyeCenter.x;
  const dy = pointer.y - eyeCenter.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { x: 0, y: 0 };
  // 距离越远趋近上限,靠近眼睛中心时平滑衰减防止抖动
  const gain = dist / (dist + 88);
  return {
    x: (dx / dist) * 2.1 * gain,
    y: (dy / dist) * 1.45 * gain,
  };
}

/** 记录连续摸头的时间戳并判断是否进入害羞连击。 */
export function recordPokeCombo(
  history: ReadonlyArray<number>,
  now: number,
): { readonly nextHistory: ReadonlyArray<number>; readonly shy: boolean } {
  const recent = history.filter((stamp) => now - stamp <= POKE_COMBO_WINDOW_MS);
  const nextHistory = [...recent, now];
  return {
    nextHistory,
    shy: nextHistory.length >= POKE_COMBO_COUNT,
  };
}

/** 从线程运行时信号推导吉祥物的业务活动状态。 */
export function deriveMascotActivity(input: {
  readonly pendingCount: number;
  readonly activeRun: boolean;
  readonly runningTool: boolean;
  readonly commandError: boolean;
  readonly recentOutcome: "completed" | "failed" | null;
}): MascotAgentActivity {
  if (input.pendingCount > 0) return "waiting";
  if (input.activeRun) return input.runningTool ? "working" : "thinking";
  if (input.recentOutcome === "completed") return "celebrate";
  if (input.recentOutcome === "failed" || input.commandError) return "error";
  return "idle";
}

/** 汇总所有信号,按优先级决定最终渲染姿态。 */
export function resolvePandaPose(input: {
  readonly dragging: boolean;
  readonly shakeDizzy: boolean;
  readonly flightMode: ReturnMode | null;
  readonly landing: boolean;
  /** 正抱着按钮。 */
  readonly hugging?: boolean;
  readonly reaction: ReactionKind | null;
  readonly activity: MascotAgentActivity;
  readonly sleeping: boolean;
  readonly idleAction: IdleMicroAction;
}): PandaPose {
  // 1. 物理拖拽与归位最高优先
  if (input.dragging) return input.shakeDizzy ? "dizzy" : "grabbed";
  if (input.flightMode !== null) return input.flightMode;
  if (input.landing) return "land";
  if (input.hugging === true) return "hug";
  // 2. 主动交互反应(摸头、连戳害羞、打招呼、晃晕余韵、喂竹子)
  if (input.reaction !== null) return input.reaction;
  // 3. 对话/Agent 实时状态
  if (input.activity !== "idle") return input.activity;
  // 4. 闲置打盹与微动作
  if (input.sleeping) return "sleep";
  if (input.idleAction !== "none") return input.idleAction;
  return "idle";
}

/** 闲置时的随机微动作轮盘(偏向自然克制,吃竹子最讨喜)。 */
export function pickNextIdleAction(random: number): Exclude<IdleMicroAction, "none"> {
  if (random < 0.44) return "munch";
  if (random < 0.76) return "ear-wiggle";
  return "peek";
}
