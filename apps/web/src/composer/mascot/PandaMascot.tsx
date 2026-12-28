import { EyeOff, Heart, Leaf, Moon, Sun } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../../i18n/index.ts";
import {
  DEFAULT_THREAD_VIEW_PREFERENCE,
  threadViewPrefsController,
} from "../../thread/threadViewPrefs.ts";
import { ContextMenu } from "../../ui/ContextMenu.tsx";
import type { MenuItem } from "../../ui/Menu.tsx";
import { toast } from "../../ui/toastStore.ts";
import { PandaArt } from "./PandaArt.tsx";
import {
  beginFlight,
  clampToViewport,
  computeEyeOffset,
  DRAG_THRESHOLD_PX,
  dragTiltFromVelocity,
  evalLandingTransform,
  LANDING_DURATION_MS,
  ledgePoint,
  MASCOT_SIZE,
  perchPoint,
  pickNextIdleAction,
  recordPokeCombo,
  resolveDrop,
  resolvePandaPose,
  SLEEP_IDLE_MS,
  stepFlight,
  type FlightState,
  type IdleMicroAction,
  type MascotAgentActivity,
  type MascotSpot,
  type Point,
  type ReactionKind,
  type ReturnMode,
} from "./pandaModel.ts";
import styles from "./PandaMascot.module.css";

export interface PandaMascotProps {
  /** 熊猫现在待的地方;渲染它的那一处传进来(输入框或侧栏的新建按钮)。 */
  readonly spot: MascotSpot;
  /** 被拎走 / 放下时通知宿主(抱着按钮时,拎走了按钮要露出来)。 */
  readonly onDetachedChange?: (detached: boolean) => void;
  /** 对话/Agent 当前的实时状态(思考、工具调用、等审批、完成、出错、空闲)。 */
  readonly activity: MascotAgentActivity;
  /** `/` / `@` 抽屉或输入框上方卡片打开时平滑缩回让路。 */
  readonly ducked: boolean;
  /** 用户正在输入框里打字:唤醒打盹中的熊猫并让视线看向输入框。 */
  readonly typing: boolean;
}

const MENU_ICON = { size: 14, strokeWidth: 1.75, "aria-hidden": true } as const;

const POKE_LINES = ["mascot.poke1", "mascot.poke2", "mascot.poke3"] as const;
const HUG_LINES = ["mascot.hug1", "mascot.hug2", "mascot.hug3"] as const;
const IDLE_DURATIONS: Record<Exclude<IdleMicroAction, "none">, number> = {
  munch: 4200,
  "ear-wiggle": 1400,
  peek: 3600,
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/** 输入框的顶边就是可以停靠的那一段。 */
function ledgeBox(): DOMRect | null {
  const rect = document.querySelector("[data-mascot-ledge]")?.getBoundingClientRect();
  return rect === undefined || rect.width === 0 ? null : rect;
}

/** 侧栏的"新建对话"按钮;侧栏收起(inert)时抱不到。 */
function perchBox(): DOMRect | null {
  const button = document.querySelector('[data-mascot-perch="new-thread"]');
  if (button === null || button.closest("[inert]") !== null) return null;
  const rect = button.getBoundingClientRect();
  return rect.width === 0 ? null : rect;
}

function spotPoint(spot: MascotSpot): Point | null {
  if (spot.kind === "new-thread") {
    const button = perchBox();
    return button === null ? null : perchPoint(button);
  }
  const ledge = ledgeBox();
  return ledge === null ? null : ledgePoint(ledge, spot.ratio);
}

/** 飞到另一处宿主时,新挂载的那只接着演落地。 */
let pendingArrival: { readonly dizzy: boolean; readonly squash: boolean } | null = null;

/**
 * zulv 熊猫吉祥物。
 *
 * - 默认挂在 `.boxWrap` 右上角,小爪搭在输入框顶边;拖到顶边的任意位置就待在那儿;
 * - 拖到侧栏"新建对话"按钮上会抱住不放,这时按钮点不了(快捷键和命令面板不受影响);
 * - 其他地方松手都回默认位置;
 * - 被拎起拖拽或松手归位飞行时通过 Portal 切到 `document.body` 顶层 `fixed`,
 *   避免被 `.root` 的 `container-type` 或 `.thread` 的 `overflow: hidden` 裁切;
 * - 回去时按落点分支演出:高处撑小降落伞飘落、低处顶竹蜻蜓飞回、左右远处爬回来、近处弹性回位,落地附带 Q 弹挤压;
 * - 高频位置与瞳孔跟随全部直接写 DOM style / CSS 变量,不触发 React 重渲染。
 */
export function PandaMascot({
  spot,
  activity,
  ducked,
  typing,
  onDetachedChange,
}: PandaMascotProps) {
  const { t } = useTranslation();
  const perched = spot.kind === "new-thread";
  const anchorRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  const [hovered, setHovered] = useState(false);
  const [detached, setDetached] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [shakeDizzy, setShakeDizzy] = useState(false);
  const [flightMode, setFlightMode] = useState<ReturnMode | null>(null);
  const [facingLeft, setFacingLeft] = useState(false);
  const [landing, setLanding] = useState(false);
  const [reaction, setReaction] = useState<ReactionKind | null>(null);
  const [bubble, setBubble] = useState<string | null>(null);
  const [sleeping, setSleeping] = useState(false);
  const [idleAction, setIdleAction] = useState<IdleMicroAction>("none");

  const reactionTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const bubbleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const idleTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const idleResetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const sleepTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rafRef = useRef<number | null>(null);
  const eyeRafRef = useRef<number | null>(null);

  // 物理循环和手势用的可变 ref(不走 React state,保持 60/120fps 跟手)
  const portalPosRef = useRef<Point>({ x: 0, y: 0 });
  const flightRef = useRef<FlightState | null>(null);
  const pokeHistoryRef = useRef<ReadonlyArray<number>>([]);
  const pokeIndexRef = useRef(0);
  const shakeDizzyRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const cancelAnimationLoop = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const showBubble = useCallback((text: string, durationMs = 2000) => {
    setBubble(text);
    clearTimeout(bubbleTimer.current);
    bubbleTimer.current = setTimeout(() => setBubble(null), durationMs);
  }, []);

  const triggerReaction = useCallback(
    (kind: ReactionKind, durationMs: number, caption?: string) => {
      setSleeping(false);
      setIdleAction("none");
      setReaction(kind);
      clearTimeout(reactionTimer.current);
      reactionTimer.current = setTimeout(() => setReaction(null), durationMs);
      if (caption !== undefined) showBubble(caption, Math.min(durationMs + 250, 2400));
    },
    [showBubble],
  );

  useEffect(() => {
    onDetachedChange?.(detached);
    return () => onDetachedChange?.(false);
  }, [detached, onDetachedChange]);

  // 每次进入 detached(Portal 刚挂载到 body),立即同步坐标,避免首帧闪在左上角 (0, 0)
  useLayoutEffect(() => {
    if (!detached || portalRef.current === null) return;
    const { x, y } = portalPosRef.current;
    portalRef.current.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }, [detached]);

  // 卸载清理所有定时器、事件监听与 rAF
  useEffect(
    () => () => {
      dragCleanupRef.current?.();
      cancelAnimationLoop();
      if (eyeRafRef.current !== null) cancelAnimationFrame(eyeRafRef.current);
      clearTimeout(reactionTimer.current);
      clearTimeout(bubbleTimer.current);
      clearTimeout(idleTimer.current);
      clearTimeout(idleResetTimer.current);
      clearTimeout(sleepTimer.current);
    },
    [cancelAnimationLoop],
  );

  // Agent 开始工作或用户开始打字时自然醒来
  useEffect(() => {
    if (activity !== "idle" || typing) {
      setSleeping(false);
      setIdleAction("none");
    }
  }, [activity, typing]);

  // 正在输入时让熊猫微微低头看向输入框左边
  useEffect(() => {
    const el = bodyRef.current;
    if (el === null) return;
    if (typing && !detached && !sleeping) {
      el.style.setProperty("--eye-x", "-1.6px");
      el.style.setProperty("--eye-y", "1.3px");
    }
  }, [typing, detached, sleeping]);

  // 光标视线跟随:只在停靠、醒着、没在打字时监听,rAF 合并成每帧最多写一次 CSS 变量
  useEffect(() => {
    if (detached || ducked || sleeping || typing || prefersReducedMotion()) return;
    let latest: Point | null = null;
    const flush = () => {
      eyeRafRef.current = null;
      const pointer = latest;
      const anchor = anchorRef.current;
      const body = bodyRef.current;
      if (pointer === null || anchor === null || body === null) return;
      const rect = anchor.getBoundingClientRect();
      const offset = computeEyeOffset(pointer, {
        x: rect.left + rect.width / 2,
        y: rect.top + 16,
      });
      body.style.setProperty("--eye-x", `${offset.x.toFixed(2)}px`);
      body.style.setProperty("--eye-y", `${offset.y.toFixed(2)}px`);
    };
    const onMove = (event: PointerEvent) => {
      latest = { x: event.clientX, y: event.clientY };
      if (eyeRafRef.current === null) eyeRafRef.current = requestAnimationFrame(flush);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      if (eyeRafRef.current !== null) {
        cancelAnimationFrame(eyeRafRef.current);
        eyeRafRef.current = null;
      }
    };
  }, [detached, ducked, sleeping, typing]);

  // 闲置随机微动作(啃竹子、晃耳朵、偷看)和自动打盹,切后台暂停
  useEffect(() => {
    clearTimeout(idleTimer.current);
    clearTimeout(idleResetTimer.current);
    clearTimeout(sleepTimer.current);

    if (
      perched ||
      detached ||
      ducked ||
      dragging ||
      flightMode !== null ||
      landing ||
      reaction !== null ||
      activity !== "idle" ||
      typing ||
      prefersReducedMotion()
    )
      return;

    const scheduleMicro = () => {
      const delay = 6200 + Math.random() * 6800;
      idleTimer.current = setTimeout(() => {
        if (document.visibilityState === "hidden") {
          scheduleMicro();
          return;
        }
        const next = pickNextIdleAction(Math.random());
        setIdleAction(next);
        idleResetTimer.current = setTimeout(() => {
          setIdleAction("none");
          scheduleMicro();
        }, IDLE_DURATIONS[next]);
      }, delay);
    };

    if (!sleeping) {
      scheduleMicro();
      sleepTimer.current = setTimeout(() => {
        if (document.visibilityState !== "hidden") {
          setIdleAction("none");
          setSleeping(true);
        }
      }, SLEEP_IDLE_MS);
    }

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        clearTimeout(idleTimer.current);
        clearTimeout(idleResetTimer.current);
        setIdleAction("none");
      } else if (!sleeping) {
        clearTimeout(idleTimer.current);
        scheduleMicro();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      clearTimeout(idleTimer.current);
      clearTimeout(idleResetTimer.current);
      clearTimeout(sleepTimer.current);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    activity,
    detached,
    dragging,
    ducked,
    flightMode,
    landing,
    perched,
    reaction,
    sleeping,
    typing,
  ]);

  /** 落地瞬间的 Q 弹挤压动画。 */
  const playLanding = useCallback(
    (wasDizzy: boolean) => {
      cancelAnimationLoop();
      if (prefersReducedMotion()) {
        if (bodyRef.current !== null) bodyRef.current.style.transform = "";
        if (wasDizzy) triggerReaction("dizzy", 1600, t("mascot.dizzy"));
        return;
      }
      setLanding(true);
      const startTime = performance.now();
      const step = (now: number) => {
        const progress = Math.min(1, (now - startTime) / LANDING_DURATION_MS);
        const tf = evalLandingTransform(progress);
        if (bodyRef.current !== null) {
          bodyRef.current.style.transform = `translateY(${tf.offsetY.toFixed(2)}px) scale(${tf.scaleX.toFixed(3)}, ${tf.scaleY.toFixed(3)})`;
        }
        if (progress < 1) {
          rafRef.current = requestAnimationFrame(step);
        } else {
          rafRef.current = null;
          if (bodyRef.current !== null) bodyRef.current.style.transform = "";
          setLanding(false);
          if (wasDizzy) triggerReaction("dizzy", 1650, t("mascot.dizzy"));
        }
      };
      rafRef.current = requestAnimationFrame(step);
    },
    [cancelAnimationLoop, t, triggerReaction],
  );

  /** 到了目的地:记下落脚点;换了宿主就由那边新挂载的熊猫接着演。 */
  const arrive = useCallback(
    (target: MascotSpot, wasDizzy: boolean, squash: boolean) => {
      flightRef.current = null;
      setFlightMode(null);
      if (bodyRef.current !== null) bodyRef.current.style.transform = "";
      const moves = (target.kind === "new-thread") !== perched;
      if (moves) pendingArrival = { dizzy: wasDizzy, squash };
      threadViewPrefsController.setMascotSpot(target);
      setDetached(false);
      if (moves) return;
      if (squash) playLanding(wasDizzy);
      else if (wasDizzy) triggerReaction("dizzy", 1650, t("mascot.dizzy"));
    },
    [perched, playLanding, t, triggerReaction],
  );

  useEffect(() => {
    // 推迟一拍再取走:StrictMode 会把挂载时的 effect 跑两遍,直接取走的话动画会被第一遍的清理停掉
    const timer = setTimeout(() => {
      const arrival = pendingArrival;
      if (arrival === null) return;
      pendingArrival = null;
      if (arrival.squash) playLanding(arrival.dizzy);
      else if (arrival.dizzy) triggerReaction("dizzy", 1650, t("mascot.dizzy"));
    });
    return () => clearTimeout(timer);
  }, []);

  /** 松手后飞向落脚点(降落伞 / 竹蜻蜓 / 爬行 / 弹簧)。 */
  const startFlight = useCallback(
    (startPos: Point, releaseVel: Point, wasDizzy: boolean, target: MascotSpot) => {
      cancelAnimationLoop();
      const goal = spotPoint(target);
      // 目标不在页面上(比如这页没有输入框):直接算到了
      if (goal === null || prefersReducedMotion()) {
        arrive(target, wasDizzy, false);
        return;
      }
      const initial = beginFlight(startPos, goal, releaseVel);
      if (initial.done) {
        arrive(target, wasDizzy, true);
        return;
      }
      flightRef.current = initial;
      setFacingLeft(goal.x < startPos.x);
      setFlightMode(initial.mode);
      let prevTime = performance.now();
      let lastGoal = goal;

      const step = (now: number) => {
        const dt = (now - prevTime) / 1000;
        prevTime = now;
        const current = flightRef.current;
        if (current === null) return;
        lastGoal = spotPoint(target) ?? lastGoal;
        const next = stepFlight(current, lastGoal, dt);
        flightRef.current = next;
        portalPosRef.current = next.pos;

        if (portalRef.current !== null) {
          portalRef.current.style.transform = `translate3d(${next.pos.x.toFixed(1)}px, ${next.pos.y.toFixed(1)}px, 0)`;
        }
        if (bodyRef.current !== null) {
          bodyRef.current.style.transform = `rotate(${next.tilt.toFixed(2)}deg) scale(${next.scaleX.toFixed(3)}, ${next.scaleY.toFixed(3)})`;
        }

        if (next.done) {
          rafRef.current = null;
          // 爬回来的不弹一下
          arrive(target, wasDizzy, next.mode !== "crawl");
        } else {
          rafRef.current = requestAnimationFrame(step);
        }
      };

      rafRef.current = requestAnimationFrame(step);
    },
    [arrive, cancelAnimationLoop],
  );

  /** 单击摸头(连续戳会害羞)。 */
  const handlePoke = useCallback(() => {
    if (perched) {
      const line = HUG_LINES[pokeIndexRef.current % HUG_LINES.length]!;
      pokeIndexRef.current += 1;
      triggerReaction("poke", 1600, t(line));
      return;
    }
    const now = performance.now();
    const { nextHistory, shy } = recordPokeCombo(pokeHistoryRef.current, now);
    pokeHistoryRef.current = nextHistory;
    if (shy) {
      pokeHistoryRef.current = [];
      triggerReaction("shy", 1700, t("mascot.shy"));
      return;
    }
    const key = POKE_LINES[pokeIndexRef.current % POKE_LINES.length]!;
    pokeIndexRef.current += 1;
    triggerReaction("poke", 1250, t(key));
  }, [perched, t, triggerReaction]);

  /** 按下拖拽(支持在飞行途中一把接住再次拖动)。 */
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // 只响应主按键(左键),右键留给 ContextMenu
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();

    const startClientX = event.clientX;
    const startClientY = event.clientY;
    const alreadyFlying = flightRef.current !== null;
    if (alreadyFlying) {
      cancelAnimationLoop();
      flightRef.current = null;
      setFlightMode(null);
    }

    const baseRect =
      alreadyFlying && portalRef.current !== null
        ? portalRef.current.getBoundingClientRect()
        : (anchorRef.current?.getBoundingClientRect() ??
          event.currentTarget.getBoundingClientRect());

    const grabOffsetX = startClientX - baseRect.left;
    const grabOffsetY = startClientY - baseRect.top;
    let isDragging = alreadyFlying;
    let pos: Point = { x: baseRect.left, y: baseRect.top };
    let lastClientX = startClientX;
    let lastClientY = startClientY;
    let lastTime = performance.now();
    let vx = 0;
    let vy = 0;
    let tilt = 0;
    let lastDir = 0;
    const flips: number[] = [];

    if (alreadyFlying) {
      portalPosRef.current = pos;
      setDragging(true);
    }

    const startTiltLoop = () => {
      cancelAnimationLoop();
      const tick = () => {
        // 停止晃动时速度自然衰减,让身体平滑摆回竖直
        vx *= 0.86;
        vy *= 0.86;
        const targetTilt = dragTiltFromVelocity(vx);
        tilt += (targetTilt - tilt) * 0.24;
        if (bodyRef.current !== null) {
          bodyRef.current.style.transform = `rotate(${tilt.toFixed(2)}deg)`;
        }
        rafRef.current = requestAnimationFrame(tick);
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    if (alreadyFlying) startTiltLoop();

    const onMove = (moveEvent: PointerEvent) => {
      const now = performance.now();
      const dt = Math.max(0.008, (now - lastTime) / 1000);
      const dx = moveEvent.clientX - lastClientX;
      const dy = moveEvent.clientY - lastClientY;

      if (!isDragging) {
        if (
          Math.hypot(moveEvent.clientX - startClientX, moveEvent.clientY - startClientY) <
          DRAG_THRESHOLD_PX
        )
          return;
        isDragging = true;
        setSleeping(false);
        setIdleAction("none");
        setReaction(null);
        setBubble(null);
        shakeDizzyRef.current = false;
        setShakeDizzy(false);
        portalPosRef.current = pos;
        setDetached(true);
        setDragging(true);
        startTiltLoop();
      }

      const instVx = dx / dt;
      const instVy = dy / dt;
      vx = vx * 0.45 + instVx * 0.55;
      vy = vy * 0.45 + instVy * 0.55;

      // 快速左右来回晃动检测:短时间内方向反转 3 次就晃晕
      if (Math.abs(instVx) > 320) {
        const dir = instVx > 0 ? 1 : -1;
        if (lastDir !== 0 && dir !== lastDir) {
          flips.push(now);
          while (flips.length > 0 && now - flips[0]! > 700) flips.shift();
          if (flips.length >= 3 && !shakeDizzyRef.current) {
            shakeDizzyRef.current = true;
            setShakeDizzy(true);
          }
        }
        lastDir = dir;
      }

      pos = clampToViewport(
        { x: moveEvent.clientX - grabOffsetX, y: moveEvent.clientY - grabOffsetY },
        MASCOT_SIZE,
        { width: window.innerWidth, height: window.innerHeight },
      );
      portalPosRef.current = pos;
      if (portalRef.current !== null) {
        portalRef.current.style.transform = `translate3d(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px, 0)`;
      }

      lastClientX = moveEvent.clientX;
      lastClientY = moveEvent.clientY;
      lastTime = now;
    };

    const cleanupDrag = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      dragCleanupRef.current = null;
    };

    const finish = () => {
      cleanupDrag();
      cancelAnimationLoop();

      if (!isDragging) {
        handlePoke();
        return;
      }

      const wasDizzy = shakeDizzyRef.current;
      shakeDizzyRef.current = false;
      setShakeDizzy(false);
      setDragging(false);
      const target = resolveDrop(pos, { ledge: ledgeBox(), button: perchBox() });
      startFlight(
        pos,
        { x: vx, y: vy },
        wasDizzy,
        target ?? DEFAULT_THREAD_VIEW_PREFERENCE.mascotSpot,
      );
    };

    dragCleanupRef.current?.();
    dragCleanupRef.current = cleanupDrag;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    handlePoke();
  };

  const allItems = (): ReadonlyArray<MenuItem> => [
    {
      label: t("mascot.menu.pet"),
      icon: <Heart {...MENU_ICON} />,
      onSelect: handlePoke,
    },
    {
      label: t("mascot.menu.feed"),
      icon: <Leaf {...MENU_ICON} />,
      onSelect: () => triggerReaction("munch", 4800, t("mascot.feedLine")),
    },
    {
      label: t(sleeping ? "mascot.menu.wake" : "mascot.menu.nap"),
      icon: sleeping ? <Sun {...MENU_ICON} /> : <Moon {...MENU_ICON} />,
      onSelect: () => {
        if (sleeping) {
          setSleeping(false);
          triggerReaction("wave", 1400, t("mascot.wakeLine"));
        } else {
          clearTimeout(reactionTimer.current);
          setReaction(null);
          setIdleAction("none");
          setSleeping(true);
          showBubble(t("mascot.napLine"), 1500);
        }
      },
    },
    {
      label: t("mascot.menu.hide"),
      icon: <EyeOff {...MENU_ICON} />,
      separatorBefore: true,
      onSelect: () => {
        threadViewPrefsController.setMascot(false);
        toast.info(t("mascot.hiddenToast"), { id: "mascot-hidden" });
      },
    },
  ];

  // 抱着按钮时腾不出爪子吃竹子和打盹,只留摸头和隐藏
  const contextItems = (): ReadonlyArray<MenuItem> => {
    const items = allItems();
    return perched ? [items[0]!, items.at(-1)!] : items;
  };

  const hugging = perched && !detached;
  const pose = resolvePandaPose({
    hugging,
    dragging,
    shakeDizzy,
    flightMode,
    landing,
    reaction,
    activity,
    sleeping,
    idleAction,
  });

  const body = (
    <ContextMenu items={contextItems} disabled={dragging || flightMode !== null}>
      <div
        ref={bodyRef}
        role="button"
        tabIndex={ducked && !detached ? -1 : 0}
        className={`${styles.body} no-drag`}
        data-composer-mascot
        data-dragging={dragging || undefined}
        data-pose={pose}
        data-perched={hugging || undefined}
        data-bubble-start={
          (!detached && spot.kind === "composer" && spot.ratio !== null && spot.ratio < 0.5) ||
          undefined
        }
        aria-label={t("mascot.label")}
        title={dragging ? undefined : t(perched ? "mascot.hugTooltip" : "mascot.tooltip")}
        onPointerDown={onPointerDown}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onClick={(event) => event.stopPropagation()}
        onDoubleClick={(event) => {
          event.stopPropagation();
          triggerReaction("wave", 1500, t("mascot.waveLine"));
        }}
        onKeyDown={onKeyDown}
      >
        {bubble !== null && !dragging && flightMode === null && (
          <span className={styles.bubble} role="status">
            {bubble}
          </span>
        )}
        {hugging && <span className={styles.hugHit} />}
        <PandaArt pose={pose} hovered={hovered} facingLeft={facingLeft} />
      </div>
    </ContextMenu>
  );

  return (
    <>
      <div
        ref={anchorRef}
        className={styles.anchor}
        data-ducked={ducked && !detached ? "true" : undefined}
        data-perch={perched || undefined}
        style={
          spot.kind === "composer" && spot.ratio !== null
            ? { left: `calc((100% - ${MASCOT_SIZE.width}px) * ${spot.ratio})`, right: "auto" }
            : undefined
        }
      >
        {!detached && body}
      </div>
      {detached &&
        typeof document !== "undefined" &&
        createPortal(
          <div ref={portalRef} className={styles.portal}>
            {body}
          </div>,
          document.body,
        )}
    </>
  );
}
