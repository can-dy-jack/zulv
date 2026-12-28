import { describe, expect, it } from "vite-plus/test";
import {
  beginFlight,
  clampToViewport,
  computeEyeOffset,
  COPTER_DY_THRESHOLD,
  deriveMascotActivity,
  dragTiltFromVelocity,
  evalLandingTransform,
  CRAWL_DX_THRESHOLD,
  ledgePoint,
  parseMascotSpot,
  perchPoint,
  resolveDrop,
  PARACHUTE_DY_THRESHOLD,
  pickNextIdleAction,
  pickReturnMode,
  POKE_COMBO_COUNT,
  POKE_COMBO_WINDOW_MS,
  recordPokeCombo,
  resolvePandaPose,
  stepFlight,
} from "./pandaModel.ts";

describe("pickReturnMode", () => {
  const anchor = { x: 400, y: 500 };

  it("上方松手撑开降落伞", () => {
    expect(pickReturnMode({ x: 410, y: anchor.y + PARACHUTE_DY_THRESHOLD - 1 }, anchor)).toBe(
      "parachute",
    );
  });

  it("下方松手弹出竹蜻蜓飞回", () => {
    expect(pickReturnMode({ x: 400, y: anchor.y + COPTER_DY_THRESHOLD + 1 }, anchor)).toBe(
      "copter",
    );
  });

  it("同高度水平偏远时爬回去", () => {
    expect(pickReturnMode({ x: anchor.x - CRAWL_DX_THRESHOLD - 10, y: anchor.y }, anchor)).toBe(
      "crawl",
    );
    expect(
      pickReturnMode({ x: anchor.x + CRAWL_DX_THRESHOLD + 10, y: anchor.y - 10 }, anchor),
    ).toBe("crawl");
  });

  it("离锚点很近时弹簧回位", () => {
    expect(pickReturnMode({ x: anchor.x + 20, y: anchor.y - 12 }, anchor)).toBe("spring");
  });
});

describe("flight physics", () => {
  const anchor = { x: 400, y: 500 };

  it.each([
    ["parachute", { x: 320, y: 180 }],
    ["copter", { x: 480, y: 740 }],
    ["crawl", { x: 160, y: 495 }],
    ["spring", { x: 425, y: 488 }],
  ] as const)("%s 归位最终精确落回锚点", (expectedMode, start) => {
    let state = beginFlight(start, anchor, { x: 60, y: -40 });
    expect(state.mode).toBe(expectedMode);
    for (let i = 0; i < 400 && !state.done; i++) state = stepFlight(state, anchor, 1 / 60);
    expect(state.done).toBe(true);
    expect(state.pos).toEqual(anchor);
    expect(state.tilt).toBe(0);
  });

  it("爬行贴着落脚点的高度匀速过去,不往上跳", () => {
    let state = beginFlight({ x: 100, y: anchor.y - 20 }, anchor, { x: 0, y: 0 });
    let minY = state.pos.y;
    let lastX = state.pos.x;
    for (let i = 0; i < 600 && !state.done; i++) {
      state = stepFlight(state, anchor, 1 / 60);
      minY = Math.min(minY, state.pos.y);
      expect(state.pos.x).toBeGreaterThanOrEqual(lastX);
      lastX = state.pos.x;
      // 半秒时只爬了一小段
      if (i === 29) expect(state.pos.x).toBeLessThan(160);
    }
    expect(minY).toBe(anchor.y - 20);
    expect(state.pos).toEqual(anchor);
  });
});

describe("落脚点", () => {
  const ledge = { left: 100, top: 600, width: 700, height: 120 };
  const button = { left: 250, top: 40, width: 28, height: 28 };
  const home = ledgePoint(ledge, null);

  it("默认在输入框右上角,ratio 从左端到右端", () => {
    expect(home).toEqual({ x: 800 - 18 - 52, y: 600 + 3 - 46 });
    expect(ledgePoint(ledge, 0).x).toBe(100);
    expect(ledgePoint(ledge, 1).x).toBe(800 - 52);
  });

  it("顶边这一段哪儿松手就停哪儿,超出两端按端点算", () => {
    expect(resolveDrop({ x: 424, y: home.y - 30 }, { ledge, button })).toEqual({
      kind: "composer",
      ratio: 0.5,
    });
    expect(resolveDrop({ x: 80, y: home.y }, { ledge, button })).toEqual({
      kind: "composer",
      ratio: 0,
    });
  });

  it("别处松手哪儿也落不上", () => {
    expect(resolveDrop({ x: 424, y: 200 }, { ledge, button })).toBeNull();
    expect(
      resolveDrop({ x: 424, y: home.y + COPTER_DY_THRESHOLD + 1 }, { ledge, button }),
    ).toBeNull();
    expect(resolveDrop({ x: 900, y: home.y }, { ledge, button })).toBeNull();
    expect(resolveDrop({ x: 424, y: home.y }, { ledge: null, button: null })).toBeNull();
  });

  it("拖到新建按钮附近就抱住", () => {
    expect(resolveDrop(perchPoint(button), { ledge, button })).toEqual({ kind: "new-thread" });
    expect(resolveDrop({ x: 270, y: 50 }, { ledge, button })).toEqual({ kind: "new-thread" });
  });

  it("存坏的落脚点回默认", () => {
    expect(parseMascotSpot(undefined)).toEqual({ kind: "composer", ratio: null });
    expect(parseMascotSpot({ kind: "composer", ratio: "x" })).toEqual({
      kind: "composer",
      ratio: null,
    });
    expect(parseMascotSpot({ kind: "composer", ratio: 7 })).toEqual({ kind: "composer", ratio: 1 });
    expect(parseMascotSpot({ kind: "new-thread" })).toEqual({ kind: "new-thread" });
  });
});

describe("drag, landing, viewport and eye tracking", () => {
  it("向右拖拽产生顺时针(正)滞后倾角并钳制在合理范围", () => {
    expect(dragTiltFromVelocity(200)).toBeGreaterThan(0);
    expect(dragTiltFromVelocity(-200)).toBeLessThan(0);
    expect(dragTiltFromVelocity(5000)).toBe(26);
    expect(dragTiltFromVelocity(-5000)).toBe(-26);
  });

  it("落地形变先压扁、再轻微弹高、最后回到 1:1", () => {
    const squash = evalLandingTransform(0.3);
    expect(squash.scaleX).toBeGreaterThan(1.1);
    expect(squash.scaleY).toBeLessThan(0.9);
    const rebound = evalLandingTransform(0.64);
    expect(rebound.scaleY).toBeGreaterThan(1.05);
    expect(rebound.scaleX).toBeLessThan(0.95);
    const settled = evalLandingTransform(1);
    expect(settled.scaleX).toBeCloseTo(1, 5);
    expect(settled.scaleY).toBeCloseTo(1, 5);
    expect(settled.offsetY).toBeCloseTo(0, 5);
  });

  it("把拖拽位置钳制在视口边距内", () => {
    const clamped = clampToViewport(
      { x: -100, y: 900 },
      { width: 64, height: 56 },
      { width: 1000, height: 700 },
    );
    expect(clamped).toEqual({ x: 8, y: 700 - 56 - 8 });
  });

  it("瞳孔偏移平滑跟随光标且不超出眼眶", () => {
    expect(computeEyeOffset({ x: 100, y: 100 }, { x: 100, y: 100 })).toEqual({ x: 0, y: 0 });
    const rightDown = computeEyeOffset({ x: 900, y: 500 }, { x: 100, y: 100 });
    expect(rightDown.x).toBeGreaterThan(1);
    expect(rightDown.x).toBeLessThanOrEqual(2.1);
    expect(rightDown.y).toBeGreaterThan(0.5);
    expect(rightDown.y).toBeLessThanOrEqual(1.45);
  });
});

describe("poke combo and state priorities", () => {
  it("短时间内连戳达到阈值触发害羞,超时后重置", () => {
    let history: ReadonlyArray<number> = [];
    for (let i = 0; i < POKE_COMBO_COUNT - 1; i++) {
      const res = recordPokeCombo(history, 1000 + i * 300);
      expect(res.shy).toBe(false);
      history = res.nextHistory;
    }
    const triggered = recordPokeCombo(history, 1000 + (POKE_COMBO_COUNT - 1) * 300);
    expect(triggered.shy).toBe(true);

    const cooledDown = recordPokeCombo(triggered.nextHistory, 1000 + POKE_COMBO_WINDOW_MS + 5000);
    expect(cooledDown.shy).toBe(false);
    expect(cooledDown.nextHistory).toHaveLength(1);
  });

  it("按优先级推导 Agent 活动", () => {
    expect(
      deriveMascotActivity({
        pendingCount: 1,
        activeRun: true,
        runningTool: true,
        commandError: true,
        recentOutcome: "failed",
      }),
    ).toBe("waiting");
    expect(
      deriveMascotActivity({
        pendingCount: 0,
        activeRun: true,
        runningTool: true,
        commandError: false,
        recentOutcome: null,
      }),
    ).toBe("working");
    expect(
      deriveMascotActivity({
        pendingCount: 0,
        activeRun: true,
        runningTool: false,
        commandError: false,
        recentOutcome: null,
      }),
    ).toBe("thinking");
    expect(
      deriveMascotActivity({
        pendingCount: 0,
        activeRun: false,
        runningTool: false,
        commandError: false,
        recentOutcome: "completed",
      }),
    ).toBe("celebrate");
    expect(
      deriveMascotActivity({
        pendingCount: 0,
        activeRun: false,
        runningTool: false,
        commandError: true,
        recentOutcome: null,
      }),
    ).toBe("error");
  });

  it("姿态优先级:拖拽 > 归位飞行 > 落地 > 交互反应 > Agent 活动 > 睡眠 > 闲置微动作", () => {
    const base = {
      dragging: false,
      shakeDizzy: false,
      flightMode: null,
      landing: false,
      reaction: null,
      activity: "idle" as const,
      sleeping: false,
      idleAction: "none" as const,
    };
    expect(resolvePandaPose({ ...base, dragging: true, activity: "working" })).toBe("grabbed");
    expect(resolvePandaPose({ ...base, dragging: true, shakeDizzy: true })).toBe("dizzy");
    expect(resolvePandaPose({ ...base, flightMode: "parachute", reaction: "poke" })).toBe(
      "parachute",
    );
    expect(resolvePandaPose({ ...base, landing: true, activity: "thinking" })).toBe("land");
    expect(resolvePandaPose({ ...base, reaction: "shy", activity: "working" })).toBe("shy");
    expect(resolvePandaPose({ ...base, activity: "working", sleeping: true })).toBe("working");
    expect(resolvePandaPose({ ...base, sleeping: true, idleAction: "munch" })).toBe("sleep");
    expect(resolvePandaPose({ ...base, idleAction: "munch" })).toBe("munch");
    expect(resolvePandaPose(base)).toBe("idle");
  });

  it("闲置动作分布覆盖吃竹子、晃耳朵、偷看", () => {
    expect(pickNextIdleAction(0.1)).toBe("munch");
    expect(pickNextIdleAction(0.5)).toBe("ear-wiggle");
    expect(pickNextIdleAction(0.9)).toBe("peek");
  });
});
