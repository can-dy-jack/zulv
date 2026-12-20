import { Check } from "lucide-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { useTranslation } from "../../i18n/index.ts";
import { indexToProgress } from "./dragMath.ts";
import styles from "./EffortSliders.module.css";
import {
  mountPrismCrystal,
  type PrismCrystalController,
  type PrismCrystalState,
} from "./prismCrystalCanvas.ts";
import { paintPrismDither, parseHexColorRgb } from "./prismDitherCanvas.ts";
import { StardustField } from "./StardustField.tsx";
import type { EffortSliderProps, EffortSliderVariant } from "./types.ts";
import { useEffortDrag, type UseEffortDragResult } from "./useEffortDrag.ts";

function rootStyle(
  accentColor: string | undefined,
  progress: number,
  extra?: Record<string, string>,
): CSSProperties {
  return {
    ...(accentColor === undefined ? {} : { "--effort-accent": accentColor }),
    "--effort-progress": progress.toFixed(4),
    ...extra,
  } as CSSProperties;
}

const percentText = (progress: number): string => `${Math.round(progress * 100)}%`;

function resolveSliderDisplay<T extends HTMLElement>(
  drag: Pick<UseEffortDragResult<T>, "hasSelection" | "dragging" | "activeIndex" | "activeOption">,
  count: number,
  ariaLabel: string | undefined,
) {
  const active = drag.activeOption ?? { id: "", label: "" };
  const shownIndex = drag.hasSelection || drag.dragging ? drag.activeIndex : -1;
  const unset = shownIndex < 0;
  const activeLabel = unset ? (ariaLabel ?? active.label) : active.label;
  return {
    active,
    shownIndex,
    unset,
    activeLabel,
    stepLabel: `${shownIndex + 1}/${count}`,
    valuetext: activeLabel,
  };
}

/** 在客户端监听 `<html data-color-scheme>` 变化,避免在模块顶层读取 DOM/localStorage 破坏 SSR 与 Node 测试。 */
function useSurfaceDark(): boolean {
  const [dark, setDark] = useState(true);
  useEffect(() => {
    const root = document.documentElement;
    const sync = () => setDark(root.dataset.colorScheme !== "light");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["data-color-scheme"] });
    return () => observer.disconnect();
  }, []);
  return dark;
}

/** 在客户端监听系统减少动画偏好。 */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return reduced;
}

interface PrismParticle {
  readonly id: number;
  readonly y: number;
  readonly phase: number;
  readonly brightness: number;
  readonly delayFrac: number;
  readonly durScale: number;
}

/** Obsidian Prism 22 颗黄金比例交错星尘粒子表(移植自 upstream-client.js)。 */
const PRISM_PARTICLES: ReadonlyArray<PrismParticle> = (() => {
  const count = 22;
  const goldenRatio = 0.6180339887498949;
  const starHash01 = (index: number, salt: number) => {
    const value = ((index + 1) * salt * 2654435761) % 4294967296;
    return ((value >>> 8) % 1000) / 1000;
  };
  const slots = [10, 21, 1, 8, 19, 6, 17, 4, 15, 2, 13, 20, 0, 11, 18, 9, 16, 7, 14, 5, 12, 3];
  const items = Array.from({ length: count }, (_, i) => ({
    id: i,
    y: 0,
    phase: ((i + 1) * goldenRatio) % 1,
    brightness: Math.round((0.5 + 0.5 * starHash01(i, 61)) * 1000) / 1000,
    delayFrac: 0,
    durScale: 1 - 0.08 + 2 * 0.08 * starHash01(i, 29),
  }));
  const byPhase = items.map((_, i) => i).sort((a, b) => items[a]!.phase - items[b]!.phase);
  return items.map((item, idx) => {
    const rank = byPhase.indexOf(idx);
    const y = Math.round((8 + (slots[rank]! / (count - 1)) * 84) * 100) / 100;
    const delayFrac = (item.phase + starHash01(idx, 53) * 0.03) % 1;
    return { ...item, y, delayFrac };
  });
})();

/** 计算剔除首档 `off` 后的能量进度 [0, 1]。 */
function computePrismEnergy(progress: number, hasOffFirst: boolean, count: number): number {
  const start = hasOffFirst && count > 1 ? 1 / (count - 1) : 0;
  if (progress <= start || start >= 1) return 0;
  return Math.min(1, Math.max(0, (progress - start) / (1 - start)));
}

interface CosmicStar {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly delay: number;
  readonly duration: number;
  readonly tier: 0 | 1 | 2;
  readonly bright: boolean;
}

/** 确定性星尘粒子表(保证 SSR/水合一致,拖拽遮罩展开时星尘锚定在轨道空间内不拉伸)。 */
const COSMIC_STARS: ReadonlyArray<CosmicStar> = Array.from({ length: 44 }, (_, i) => {
  const hash = (seed: number) => {
    const raw = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
    return raw - Math.floor(raw);
  };
  const h1 = hash(i + 1);
  const h2 = hash(i + 101);
  const h3 = hash(i + 211);
  const h4 = hash(i + 307);
  const tier: 0 | 1 | 2 = i < 16 ? 0 : i < 30 ? 1 : 2;
  return {
    id: i,
    x: 3 + h1 * 92,
    y: 14 + h2 * 72,
    size: 1.2 + h3 * 1.7,
    delay: -(h4 * 5.2),
    duration: 2.2 + h3 * 2.8,
    tier,
    bright: h4 > 0.72,
  };
});

/**
 * 风格 1:圆润胶囊推杆
 * 饱满圆角粗胶囊轨道 + 同心包裹圆形滑块的强调色填充 + 内嵌档位圆点。
 */
export function CapsulePillSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: compact ? 15 : 18 },
    magnetic: 0.44,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );

  return (
    <div
      className={`${styles.sliderRoot} ${styles.claudePillRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress, {
        "--pill-stops": String(count),
      })}
      data-effort-variant="capsulePill"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.activeLabel}>{activeLabel}</span>
        </span>
        <span className={styles.stepPill}>{stepLabel}</span>
      </div>

      <div className={styles.claudePillWrap}>
        <div
          ref={drag.trackRef}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-label={ariaLabel ?? active.label}
          aria-valuemin={0}
          aria-valuemax={count - 1}
          aria-valuenow={drag.activeIndex}
          aria-valuetext={valuetext}
          aria-disabled={disabled || undefined}
          className={styles.claudePillTrack}
          {...drag.handlers}
        >
          <div className={styles.claudePillFill} aria-hidden />
          {options.map((option, index) => {
            const pos = indexToProgress(index, count);
            const passed = shownIndex >= 0 && index < shownIndex;
            const current = index === shownIndex;
            return (
              <span
                key={option.id}
                className={styles.claudePillDot}
                data-passed={passed || undefined}
                data-active={current || undefined}
                style={{ "--dot-pos": pos.toFixed(4) } as CSSProperties}
                aria-hidden
              />
            );
          })}
          <span className={styles.claudePillThumb} aria-hidden />
        </div>

        <div className={styles.claudePillLabels}>
          {options.map((option, index) => {
            const isCurrent = index === shownIndex;
            const pos = indexToProgress(index, count);
            const showText =
              !compact || count <= 4 || isCurrent || index === 0 || index === count - 1;
            return (
              <button
                key={option.id}
                type="button"
                disabled={disabled}
                className={styles.claudePillTickBtn}
                data-active={isCurrent || undefined}
                style={{ "--dot-pos": pos.toFixed(4) } as CSSProperties}
                onClick={() => drag.selectIndex(index)}
              >
                {showText ? option.label : "·"}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * 风格 2:星云流光
 * 最低档静默灰轨;向右拖动时由深钴蓝渐变为深紫星云,世界空间锚定的微尘星光漂浮闪烁并伴随星云光波扫过。
 */
export function NebulaDriftSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: compact ? 13 : 16 },
    magnetic: 0.38,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );
  const p = drag.visualProgress;
  // 0 档无填充;>0 档平滑亮起并在中高档切入深紫星云
  const activeAlpha = unset ? 0 : Math.min(1, p * 4.5);
  const cosmicBlend = unset ? 0 : Math.min(1, Math.max(0, (p - 0.28) / 0.62));
  const shimmerDuration = Math.max(2.4, 4.4 - p * 1.8);
  const driftDuration = Math.max(4.5, 9.5 - p * 4.2);

  return (
    <div
      className={`${styles.sliderRoot} ${styles.cosmicRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, p, {
        "--cosmic-active": activeAlpha.toFixed(4),
        "--cosmic-purple": cosmicBlend.toFixed(4),
        "--cosmic-shimmer-dur": `${shimmerDuration.toFixed(2)}s`,
        "--cosmic-drift-dur": `${driftDuration.toFixed(2)}s`,
      })}
      data-effort-variant="nebulaDrift"
      data-custom-accent={accentColor !== undefined || undefined}
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.cosmicDot} aria-hidden />
          <span className={styles.activeLabel}>{activeLabel}</span>
        </span>
        <span className={styles.stepPill}>{stepLabel}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.cosmicTrack}
        {...drag.handlers}
      >
        {/* 轨道底部的微弱档位圆点(最低档时可见) */}
        {options.map((option, index) => {
          const pos = indexToProgress(index, count);
          return (
            <span
              key={option.id}
              className={styles.cosmicDetent}
              style={{ "--dot-pos": pos.toFixed(4) } as CSSProperties}
              aria-hidden
            />
          );
        })}

        {/* 星云与星尘层:铺满整条轨道并用 clip-path 随滑块展开,星尘不拉伸 */}
        <div className={styles.cosmicNebulaClip} aria-hidden>
          <div className={styles.cosmicGradBlue} />
          <div className={styles.cosmicGradViolet} />
          <div className={styles.cosmicSheen} />
          <div className={styles.cosmicStarfield}>
            {COSMIC_STARS.map((star) => {
              const tierGate =
                star.tier === 0
                  ? 1
                  : star.tier === 1
                    ? 0.25 + p * 0.75
                    : Math.max(0, (p - 0.3) / 0.7);
              if (tierGate <= 0.02) return null;
              return (
                <span
                  key={star.id}
                  className={styles.cosmicStar}
                  data-bright={star.bright || undefined}
                  style={
                    {
                      left: `${star.x.toFixed(2)}%`,
                      top: `${star.y.toFixed(2)}%`,
                      width: `${star.size.toFixed(1)}px`,
                      height: `${star.size.toFixed(1)}px`,
                      "--star-opacity": (tierGate * (star.bright ? 0.96 : 0.76)).toFixed(3),
                      "--star-delay": `${star.delay.toFixed(2)}s`,
                      "--star-dur": `${star.duration.toFixed(2)}s`,
                    } as CSSProperties
                  }
                />
              );
            })}
          </div>
        </div>

        {/* 纯白实心圆形推钮 */}
        <span className={styles.cosmicThumb} aria-hidden />
      </div>

      <div
        className={styles.tickLabels}
        data-dense={count >= 6 || compact || undefined}
        style={{ "--tick-inset": compact ? "13px" : "16px" } as CSSProperties}
      >
        {options.map((option, index) => {
          const isCurrent = index === shownIndex;
          const pos = indexToProgress(index, count) * 100;
          const showText =
            !compact || count <= 4 || isCurrent || index === 0 || index === count - 1;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.tickButton}
              data-active={isCurrent || undefined}
              data-edge={index === 0 ? "start" : index === count - 1 ? "end" : undefined}
              style={{ left: `${pos}%` }}
              onClick={() => drag.selectIndex(index)}
            >
              {showText ? option.label : "·"}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 3:星空流光
 * 28px 胶囊轨道 + 蓝→紫渐变底 + 紫罗兰能量叠加 + 100° 斜向扫光束 + 22 颗自右向左流淌的星尘粒子。
 */
export function StarStreamSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: compact ? 12 : 14 },
    magnetic: 0.36,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );
  const p = drag.visualProgress;
  const hasOffFirst = options[0]?.id === "off";
  const energy = unset ? 0 : computePrismEnergy(p, hasOffFirst, count);
  const speed = Math.min(2, Math.max(0.35, 2 * energy));
  const visibleStars = Math.round(energy * PRISM_PARTICLES.length);
  const starLayerOpacity = energy <= 0 ? 0 : Math.round((0.6 + 0.4 * energy) * 1000) / 1000;

  return (
    <div
      className={`${styles.sliderRoot} ${styles.prismRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, p, {
        "--prism-energy": energy.toFixed(3),
        "--prism-star-opacity": String(starLayerOpacity),
      })}
      data-effort-variant="starStream"
      data-energy={energy > 0 ? "1" : "0"}
      data-custom-accent={accentColor !== undefined || undefined}
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.prismDot} aria-hidden />
          <span
            key={unset ? "__unset__" : active.id}
            className={`${styles.activeLabel} ${styles.prismValueRise}`}
          >
            {activeLabel}
          </span>
        </span>
        <span className={styles.stepPill}>{stepLabel}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.prismTrack}
        {...drag.handlers}
      >
        <div className={styles.prismFill} aria-hidden />
        <div className={styles.prismEnergy} aria-hidden>
          <div className={styles.prismEnergySweep} />
        </div>
        <div className={styles.prismStars} aria-hidden>
          {PRISM_PARTICLES.map((star, index) => {
            if (index >= visibleStars) return null;
            const dur = ((1.5 * 2) / speed) * star.durScale;
            const delay = -(star.delayFrac * dur);
            return (
              <span
                key={star.id}
                className={styles.prismStar}
                style={{
                  top: `${star.y}%`,
                  animationDuration: `${dur.toFixed(3)}s`,
                  animationDelay: `${delay.toFixed(3)}s`,
                }}
              >
                <span
                  className={styles.prismStarDot}
                  style={{ "--prism-b": String(star.brightness) } as CSSProperties}
                />
              </span>
            );
          })}
        </div>
        <div className={styles.prismTicks} aria-hidden>
          {options.map((option, index) => {
            const pos = indexToProgress(index, count);
            const passed = !unset && p + 1e-4 >= pos;
            return (
              <span
                key={option.id}
                className={styles.prismTick}
                data-on={passed || undefined}
                style={{ "--dot-pos": pos.toFixed(4) } as CSSProperties}
              />
            );
          })}
        </div>
        <span className={styles.prismKnob} aria-hidden />
      </div>

      <div
        className={styles.tickLabels}
        data-dense={count >= 6 || compact || undefined}
        style={{ "--tick-inset": compact ? "12px" : "14px" } as CSSProperties}
      >
        {options.map((option, index) => {
          const isCurrent = index === shownIndex;
          const pos = indexToProgress(index, count) * 100;
          const showText =
            !compact || count <= 4 || isCurrent || index === 0 || index === count - 1;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.tickButton}
              data-active={isCurrent || undefined}
              data-edge={index === 0 ? "start" : index === count - 1 ? "end" : undefined}
              style={{ left: `${pos}%` }}
              onClick={() => drag.selectIndex(index)}
            >
              {showText ? option.label : "·"}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 4:像素矩阵
 * 深色下为 6 行双波干涉闪烁紫罗兰像素点阵,浅色下为合并瓷砖光栅,配竖条抓手圆角矩形推钮。
 */
export function PixelMatrixSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: compact ? 12 : 14 },
    magnetic: 0.36,
  });
  const isDark = useSurfaceDark();
  const reduceMotion = useReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const count = options.length;
  const p = drag.visualProgress;
  const hasOffFirst = options[0]?.id === "off";
  const energy = computePrismEnergy(p, hasOffFirst, count);
  // 首档非 off 时给一缕基础像素纹理,越向右拖动像素波纹越密越快
  const intensity =
    (!drag.hasSelection && !drag.dragging) ||
    activeIsOff(options[drag.activeIndex]?.id) ||
    count === 0
      ? 0
      : hasOffFirst
        ? Math.round(Math.pow(energy, 1.45) * 1000) / 1000
        : Math.round((0.28 + 0.72 * Math.pow(p, 1.35)) * 1000) / 1000;
  const speed = Math.min(2, Math.max(0.35, 2 * Math.max(energy, 0.25))) / 2;

  const stateRef = useRef({
    isDark,
    reduceMotion,
    intensity,
    speed,
    progress: p,
    accentRgb: parseHexColorRgb(accentColor),
  });
  stateRef.current = {
    isDark,
    reduceMotion,
    intensity,
    speed,
    progress: p,
    accentRgb: parseHexColorRgb(accentColor),
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const track = drag.trackRef.current;
    if (canvas === null || track === null) return;
    const ctx = canvas.getContext("2d");
    if (ctx === null) return;

    let rafId = 0;
    let flowTime = 0;
    let lastTs = 0;
    let sweepProgress = 0;
    const sweepStart = performance.now();

    const draw = (now: number) => {
      const st = stateRef.current;
      const tW = track.clientWidth || 240;
      const tH = track.clientHeight || (compact ? 24 : 28);
      const radius = compact ? 12 : 14;
      const fillW = Math.max(1, Math.min(tW, Math.round(radius + (tW - radius * 2) * st.progress)));
      const dpr = Math.max(1, Math.min(2.5, window.devicePixelRatio || 1));
      const bw = Math.max(1, Math.round(tW * dpr));
      const bh = Math.max(1, Math.round(tH * dpr));
      if (canvas.width !== bw) canvas.width = bw;
      if (canvas.height !== bh) canvas.height = bh;

      if (st.reduceMotion) {
        sweepProgress = 1;
      } else {
        sweepProgress = Math.min(1, Math.max(0, (now - sweepStart) / 1100));
        if (lastTs > 0) {
          flowTime += Math.min(0.05, Math.max(0, (now - lastTs) / 1000)) * st.speed;
        }
        lastTs = now;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, tW, tH);
      if (st.intensity > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, fillW, tH);
        ctx.clip();
        paintPrismDither(ctx, fillW, tH, {
          dark: st.isDark,
          progress: sweepProgress,
          timeSec: flowTime,
          intensity: st.intensity,
          accentRgb: st.accentRgb,
        });
        ctx.restore();
      }
    };

    const tick = (now: number) => {
      rafId = 0;
      if (document.hidden) return;
      draw(now);
      if (!stateRef.current.reduceMotion && stateRef.current.intensity > 0) {
        rafId = requestAnimationFrame(tick);
      }
    };

    const start = () => {
      if (rafId === 0 && !document.hidden) {
        lastTs = 0;
        rafId = requestAnimationFrame(tick);
      }
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (rafId !== 0) cancelAnimationFrame(rafId);
        rafId = 0;
      } else {
        start();
      }
    };

    draw(performance.now());
    if (!reduceMotion && intensity > 0) start();

    const ro =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(() => draw(performance.now()))
        : null;
    ro?.observe(track);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      if (rafId !== 0) cancelAnimationFrame(rafId);
      ro?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [compact, drag.trackRef, intensity > 0, isDark, reduceMotion, accentColor, p]);

  if (count === 0) return null;
  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );

  return (
    <div
      className={`${styles.sliderRoot} ${styles.prismRoot} ${styles.prismDitherRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, p, {
        "--prism-energy": intensity.toFixed(3),
      })}
      data-effort-variant="pixelMatrix"
      data-energy={intensity > 0 ? "1" : "0"}
      data-custom-accent={accentColor !== undefined || undefined}
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.prismDot} aria-hidden />
          <span
            key={unset ? "__unset__" : active.id}
            className={`${styles.activeLabel} ${styles.prismValueRise}`}
          >
            {activeLabel}
          </span>
        </span>
        <span className={styles.stepPill}>{stepLabel}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.prismTrack}
        {...drag.handlers}
      >
        <div className={styles.prismDitherWash} aria-hidden />
        <canvas ref={canvasRef} className={styles.prismDitherCanvas} aria-hidden />
        <div className={styles.prismTicks} aria-hidden>
          {options.map((option, index) => {
            const pos = indexToProgress(index, count);
            const passed = !unset && p + 1e-4 >= pos;
            return (
              <span
                key={option.id}
                className={styles.prismTick}
                data-on={passed || undefined}
                style={{ "--dot-pos": pos.toFixed(4) } as CSSProperties}
              />
            );
          })}
        </div>
        <span className={styles.prismDitherKnob} aria-hidden>
          <span className={styles.prismDitherNotch} />
        </span>
      </div>

      <div
        className={styles.tickLabels}
        data-dense={count >= 6 || compact || undefined}
        style={{ "--tick-inset": compact ? "12px" : "14px" } as CSSProperties}
      >
        {options.map((option, index) => {
          const isCurrent = index === shownIndex;
          const pos = indexToProgress(index, count) * 100;
          const showText =
            !compact || count <= 4 || isCurrent || index === 0 || index === count - 1;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.tickButton}
              data-active={isCurrent || undefined}
              data-edge={index === 0 ? "start" : index === count - 1 ? "end" : undefined}
              style={{ left: `${pos}%` }}
              onClick={() => drag.selectIndex(index)}
            >
              {showText ? option.label : "·"}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const activeIsOff = (id: string | undefined): boolean => id === "off";

/**
 * 风格 5:切工水晶
 * WebGL2 Voronoi 切面光栅(无 WebGL2 时自动降级 2D 切面)+ 指针近场柯西色散 + 4 路异步星芒 + 磨砂水晶圆钮。
 */
export function CutCrystalSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: compact ? 12 : 14 },
    magnetic: 0.36,
  });
  const isDark = useSurfaceDark();
  const reduceMotion = useReducedMotion();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const knobRef = useRef<HTMLSpanElement | null>(null);
  const controllerRef = useRef<PrismCrystalController | null>(null);
  const rafRef = useRef<number>(0);
  const lastMsRef = useRef<number>(0);
  const [force2D, setForce2D] = useState(false);

  const count = options.length;
  const p = drag.visualProgress;

  // 把滑块进度的圆心坐标换算成整条轨道宽度的 [radius/W .. 1 - radius/W] 比例
  const computeFillRatio = (): number => {
    const track = drag.trackRef.current;
    const radius = compact ? 12 : 14;
    const w = track?.clientWidth || 240;
    return Math.min(1, Math.max(0, (radius + (w - radius * 2) * p) / Math.max(1, w)));
  };

  const stateRef = useRef<PrismCrystalState>({
    isDark,
    reduceMotion,
    fillRatio: 0.6,
    accentColor,
  });
  stateRef.current = {
    isDark,
    reduceMotion,
    fillRatio: computeFillRatio(),
    accentColor,
  };

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;
    const canvas = document.createElement("canvas");
    canvas.className = styles.prismCrystalCanvas ?? "";
    canvas.setAttribute("aria-hidden", "true");
    host.replaceChildren(canvas);

    const ctrl = mountPrismCrystal(canvas, () => stateRef.current, {
      force2D,
      onWebglLost: () => setForce2D(true),
    });
    if (ctrl === null) {
      canvas.remove();
      return;
    }
    controllerRef.current = ctrl;

    const loop = (now: number) => {
      rafRef.current = 0;
      if (document.hidden || controllerRef.current !== ctrl) return;
      const dt =
        lastMsRef.current > 0
          ? Math.min(0.05, Math.max(0.002, (now - lastMsRef.current) / 1000))
          : 0.016;
      lastMsRef.current = now;
      ctrl.step(dt);
      if (!ctrl.isIdle() && !stateRef.current.reduceMotion && !document.hidden) {
        rafRef.current = requestAnimationFrame(loop);
      }
    };

    const kick = () => {
      if (rafRef.current === 0 && !document.hidden) {
        lastMsRef.current = performance.now();
        rafRef.current = requestAnimationFrame(loop);
      }
    };

    ctrl.wake();
    ctrl.step(0.016);
    if (!ctrl.isIdle() && !reduceMotion) kick();

    const onVisibility = () => {
      if (document.hidden) {
        if (rafRef.current !== 0) cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      } else {
        ctrl.step(0.016);
        if (!ctrl.isIdle() && !stateRef.current.reduceMotion) kick();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (rafRef.current !== 0) cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
      controllerRef.current = null;
      ctrl.dispose();
      canvas.remove();
    };
  }, [compact, force2D]);

  // 当主题、强调色、档位或减弱动效变化时重绘并唤醒光波
  useEffect(() => {
    const ctrl = controllerRef.current;
    if (ctrl === null) return;
    ctrl.setReduceMotion(reduceMotion);
    ctrl.step(0.016);
    if (!ctrl.isIdle() && !reduceMotion && rafRef.current === 0 && !document.hidden) {
      lastMsRef.current = performance.now();
      const resume = (now: number) => {
        rafRef.current = 0;
        if (document.hidden || controllerRef.current !== ctrl) return;
        const dt = Math.min(0.05, Math.max(0.002, (now - lastMsRef.current) / 1000));
        lastMsRef.current = now;
        ctrl.step(dt);
        if (!ctrl.isIdle() && !stateRef.current.reduceMotion) {
          rafRef.current = requestAnimationFrame(resume);
        }
      };
      rafRef.current = requestAnimationFrame(resume);
    }
  }, [p, isDark, accentColor, reduceMotion]);

  if (count === 0) return null;
  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );

  const syncPointer = (clientX: number, clientY: number) => {
    const knob = knobRef.current;
    if (knob !== null) {
      if (clientX > -2000 && !reduceMotion) {
        const kr = knob.getBoundingClientRect();
        const lx = clientX - kr.left;
        const ly = clientY - kr.top;
        if (Math.hypot(lx - kr.width * 0.5, ly - kr.height * 0.5) <= 56) {
          knob.style.setProperty("--knob-px", `${lx.toFixed(1)}px`);
          knob.style.setProperty("--knob-py", `${ly.toFixed(1)}px`);
        } else {
          knob.style.removeProperty("--knob-px");
          knob.style.removeProperty("--knob-py");
        }
      } else {
        knob.style.removeProperty("--knob-px");
        knob.style.removeProperty("--knob-py");
      }
    }

    const ctrl = controllerRef.current;
    if (ctrl === null) return;
    ctrl.setPointerClient(clientX, clientY);
    ctrl.step(0.016);
    if (!ctrl.isIdle() && !reduceMotion && rafRef.current === 0 && !document.hidden) {
      lastMsRef.current = performance.now();
      const run = (now: number) => {
        rafRef.current = 0;
        if (document.hidden || controllerRef.current !== ctrl) return;
        const dt = Math.min(0.05, Math.max(0.002, (now - lastMsRef.current) / 1000));
        lastMsRef.current = now;
        ctrl.step(dt);
        if (!ctrl.isIdle() && !stateRef.current.reduceMotion) {
          rafRef.current = requestAnimationFrame(run);
        }
      };
      rafRef.current = requestAnimationFrame(run);
    }
  };

  const handleTrackPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    syncPointer(event.clientX, event.clientY);
    drag.handlers.onPointerDown(event);
  };

  const handleTrackPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    syncPointer(event.clientX, event.clientY);
    drag.handlers.onPointerMove(event);
  };

  const handleTrackPointerLeave = () => {
    if (!drag.dragging) syncPointer(-9999, -9999);
  };

  return (
    <div
      className={`${styles.sliderRoot} ${styles.prismCrystalRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, p)}
      data-effort-variant="cutCrystal"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.prismCrystalGem} aria-hidden />
          <span
            key={unset ? "__unset__" : active.id}
            className={`${styles.activeLabel} ${styles.prismValueRise}`}
          >
            {activeLabel}
          </span>
        </span>
        <span className={styles.stepPill}>{stepLabel}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.prismCrystalTrack}
        onPointerDown={handleTrackPointerDown}
        onPointerMove={handleTrackPointerMove}
        onPointerUp={drag.handlers.onPointerUp}
        onPointerCancel={drag.handlers.onPointerCancel}
        onPointerLeave={handleTrackPointerLeave}
        onKeyDown={drag.handlers.onKeyDown}
      >
        <div ref={hostRef} className={styles.prismCrystalHost} aria-hidden />
        <div className={styles.prismTicks} aria-hidden>
          {options.map((option, index) => {
            const pos = indexToProgress(index, count);
            const passed = !unset && p + 1e-4 >= pos;
            return (
              <span
                key={option.id}
                className={styles.prismTick}
                data-on={passed || undefined}
                style={{ "--dot-pos": pos.toFixed(4) } as CSSProperties}
              />
            );
          })}
        </div>
        <span ref={knobRef} className={styles.prismCrystalKnob} aria-hidden />
      </div>

      <div
        className={styles.tickLabels}
        data-dense={count >= 6 || compact || undefined}
        style={{ "--tick-inset": compact ? "12px" : "14px" } as CSSProperties}
      >
        {options.map((option, index) => {
          const isCurrent = index === shownIndex;
          const pos = indexToProgress(index, count) * 100;
          const showText =
            !compact || count <= 4 || isCurrent || index === 0 || index === count - 1;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.tickButton}
              data-active={isCurrent || undefined}
              data-edge={index === 0 ? "start" : index === count - 1 ? "end" : undefined}
              style={{ left: `${pos}%` }}
              onClick={() => drag.selectIndex(index)}
            >
              {showText ? option.label : "·"}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 6:触感刻度轨(细轨磁吸风格)
 * 凹槽轨道 + 能量填充条 + 磁吸圆钮 + 拖拽时悬浮气泡读数 + 呼吸光晕。
 */
export function TactileRailSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: 11 },
    magnetic: 0.42,
  });
  const count = options.length;
  if (count === 0) return null;

  const pct = drag.visualProgress * 100;
  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );

  return (
    <div
      className={`${styles.sliderRoot} ${styles.tactileRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="tactileRail"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span
            className={styles.claudeOrb}
            style={{ opacity: unset ? 0.25 : 0.35 + drag.visualProgress * 0.65 }}
            aria-hidden
          />
          <span className={styles.activeLabel}>{activeLabel}</span>
        </span>
        <span className={styles.stepPill}>{stepLabel}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.claudeTrackHit}
        {...drag.handlers}
      >
        <div className={styles.claudeTrack}>
          <div className={styles.claudeFill} style={{ width: `${pct}%` }} />
          {options.map((option, index) => {
            const pos = indexToProgress(index, count) * 100;
            const passed = shownIndex >= 0 && index <= shownIndex;
            return (
              <span
                key={option.id}
                className={styles.claudeDetent}
                data-passed={passed || undefined}
                data-active={index === shownIndex || undefined}
                style={{ left: `${pos}%` }}
                aria-hidden
              />
            );
          })}
        </div>

        <div className={styles.claudeThumbAnchor} style={{ left: `${pct}%` }}>
          {drag.dragging && (
            <span className={styles.claudeBubble} aria-hidden>
              {active.label}
            </span>
          )}
          <span className={styles.claudeThumb} aria-hidden>
            <span className={styles.claudeGrip} />
          </span>
        </div>
      </div>

      <div
        className={styles.tickLabels}
        data-dense={count >= 6 || compact || undefined}
        style={{ "--tick-inset": "11px" } as CSSProperties}
      >
        {options.map((option, index) => {
          const isCurrent = index === shownIndex;
          const pos = indexToProgress(index, count) * 100;
          // 紧凑模式下档位较多时只显示首/中/当前/尾文字,其余保留可点小圆点避免挤叠
          const showText =
            !compact || count <= 4 || isCurrent || index === 0 || index === count - 1;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.tickButton}
              data-active={isCurrent || undefined}
              data-edge={index === 0 ? "start" : index === count - 1 ? "end" : undefined}
              style={{ left: `${pos}%` }}
              onClick={() => drag.selectIndex(index)}
            >
              {showText ? option.label : "·"}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 4:精密游标标尺(仪器游标风格)
 * 微米级细分刻度窗 + 高斯波纹抬升点亮 + 等宽遥测读数 + 机械游标卡尺滑块。
 */
export function VernierDialSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: 10 },
    magnetic: 0.48,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, activeLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );
  const pct = drag.visualProgress * 100;
  // 每两档之间插 4 道细分刻度,形成游标卡尺密度
  const subPerStep = compact ? 3 : 4;
  const totalTicks = count === 1 ? 1 : (count - 1) * subPerStep + 1;

  return (
    <div
      className={`${styles.sliderRoot} ${styles.codexRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="vernierDial"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.codexBadge}>{String(shownIndex + 1).padStart(2, "0")}</span>
          <span className={styles.activeLabel}>{activeLabel}</span>
        </span>
        <span className={styles.codexTelemetry}>{percentText(drag.visualProgress)}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.codexRuler}
        {...drag.handlers}
      >
        <div className={styles.codexSweep} aria-hidden />
        <div className={styles.codexTicks} aria-hidden>
          {Array.from({ length: totalTicks }, (_, i) => {
            const pos = totalTicks === 1 ? 0.5 : i / (totalTicks - 1);
            const isMajor = count === 1 || i % subPerStep === 0;
            const distance = Math.abs(pos - drag.visualProgress);
            // 高斯近距响应:靠近游标的刻度平滑抬升并点亮
            const proximity = unset ? 0 : Math.exp(-(distance * distance) / 0.012);
            const baseHeight = isMajor ? 46 : 26;
            const heightPct = Math.min(92, baseHeight + proximity * (isMajor ? 44 : 36));
            const lit = !unset && pos <= drag.visualProgress + 0.015;
            return (
              <span
                key={i}
                className={styles.codexTick}
                data-major={isMajor || undefined}
                data-lit={lit || undefined}
                style={{
                  height: `${heightPct.toFixed(1)}%`,
                  opacity: isMajor ? 0.45 + proximity * 0.55 : 0.25 + proximity * 0.65,
                }}
              />
            );
          })}
        </div>

        <div className={styles.codexCarriage} style={{ left: `${pct}%` }} aria-hidden>
          <span className={styles.codexCapTop} />
          <span className={styles.codexHairline} />
          <span className={styles.codexCapBottom} />
        </div>
      </div>

      <div
        className={styles.tickLabels}
        data-dense={count >= 6 || compact || undefined}
        style={{ "--tick-inset": "10px" } as CSSProperties}
      >
        {options.map((option, index) => {
          const isCurrent = index === shownIndex;
          const pos = indexToProgress(index, count) * 100;
          const showText =
            !compact || count <= 4 || isCurrent || index === 0 || index === count - 1;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={`${styles.tickButton} ${styles.codexTickBtn}`}
              data-active={isCurrent || undefined}
              data-edge={index === 0 ? "start" : index === count - 1 ? "end" : undefined}
              style={{ left: `${pos}%` }}
              onClick={() => drag.selectIndex(index)}
            >
              {showText ? option.label : "▪"}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 3:能量声波阶梯(Equalizer 柱状均衡器)
 * 阶梯递增的能量柱,横滑涂抹式点亮,顶端自带高亮能量帽。
 */
export function EqualizerSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: 8 },
    magnetic: 0.25,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, activeLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );

  return (
    <div
      className={`${styles.sliderRoot} ${styles.eqRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="equalizer"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.activeLabel}>{activeLabel}</span>
        </span>
        <span className={styles.stepPill}>{percentText(drag.visualProgress)}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.eqStage}
        {...drag.handlers}
      >
        {options.map((option, index) => {
          const heightPct = count === 1 ? 72 : 26 + (index / (count - 1)) * 74;
          const isCurrent = index === shownIndex;
          const isLit = shownIndex >= 0 && index <= shownIndex;
          // 拖拽经过相邻柱子时给一点渐进亮起过渡
          const continuousIdx = drag.rawProgress * Math.max(1, count - 1);
          const partial =
            drag.dragging && index > drag.activeIndex && continuousIdx > index - 0.55
              ? Math.min(1, Math.max(0, (continuousIdx - (index - 0.55)) / 0.55))
              : 0;
          return (
            <div
              key={option.id}
              className={styles.eqColumn}
              data-lit={isLit || undefined}
              data-active={isCurrent || undefined}
            >
              <div className={styles.eqBarSlot}>
                <div
                  className={styles.eqBar}
                  style={{
                    height: `${heightPct.toFixed(1)}%`,
                    ...(partial > 0 ? { opacity: 0.35 + partial * 0.45 } : undefined),
                  }}
                >
                  <span className={styles.eqCap} aria-hidden />
                </div>
              </div>
              {(!compact || count <= 4 || isCurrent) && (
                <span className={styles.eqLabel}>{option.label}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 4:流体磁吸光带(Fluid Glass Pill)
 * 可直接拖拽的毛玻璃胶囊滑块,带速度弹性形变、能量拖尾与随强度提速的轨道星芒。
 */
export function PlasmaBarSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: 14 },
    magnetic: 0.46,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );
  const slotWidthPct = 100 / count;
  const thumbLeftPct = drag.visualProgress * (100 - slotWidthPct);
  const stretchX = drag.dragging ? 1 + Math.min(0.14, Math.abs(drag.velocity) * 0.16) : 1;
  const spinSec = Math.max(1.4, 8 - drag.visualProgress * 6.4);
  const isOff = unset || active.id === "off";

  return (
    <div
      className={`${styles.sliderRoot} ${styles.plasmaRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="plasmaBar"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <svg
            className={styles.plasmaSpark}
            viewBox="0 0 18 18"
            width="16"
            height="16"
            aria-hidden
            data-idle={isOff || undefined}
            style={{ "--spark-duration": `${spinSec.toFixed(2)}s` } as CSSProperties}
          >
            <circle cx="9" cy="9" r="6.5" className={styles.plasmaOrbit} />
            <circle
              cx="9"
              cy="9"
              r={isOff ? 2 : 2.2 + drag.visualProgress * 1.4}
              className={styles.plasmaCore}
            />
          </svg>
          <span className={styles.activeLabel}>{activeLabel}</span>
        </span>
        <span className={styles.stepPill}>{stepLabel}</span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.plasmaBed}
        {...drag.handlers}
      >
        <div className={styles.plasmaInner}>
          <div
            className={styles.plasmaTrail}
            style={{ width: `${thumbLeftPct + slotWidthPct * 0.72}%` }}
            aria-hidden
          />
          <div
            className={styles.plasmaThumb}
            style={{
              width: `${slotWidthPct}%`,
              left: `${thumbLeftPct}%`,
              transform: `scaleX(${stretchX.toFixed(3)})`,
            }}
            aria-hidden
          />
          <div className={styles.plasmaSlots}>
            {options.map((option, index) => {
              const isCurrent = index === shownIndex;
              const showText = !compact || count <= 4 || isCurrent;
              return (
                <span
                  key={option.id}
                  className={styles.plasmaSlotLabel}
                  data-active={isCurrent || undefined}
                >
                  {showText ? option.label : "•"}
                </span>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * 风格 5:弧形引擎油门(Orbital Arc Gauge)
 * 220° SVG 仪表盘弧轨,沿弧拖拽滑块与放射刻度,中央实时显示档位与强度。
 */
export function OrbitalArcSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const startAngle = -110;
  const endAngle = 110;
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: {
      kind: "arc",
      centerYRatio: 0.69,
      startAngleDeg: startAngle,
      endAngleDeg: endAngle,
    },
    magnetic: 0.36,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, activeLabel, stepLabel, valuetext } = resolveSliderDisplay(
    drag,
    count,
    ariaLabel,
  );
  const cx = 110;
  const cy = 92;
  const radius = 70;

  const pointAt = (deg: number, r = radius) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx + r * Math.sin(rad), y: cy - r * Math.cos(rad) };
  };

  const arcPath = (fromDeg: number, toDeg: number, r = radius) => {
    const start = pointAt(fromDeg, r);
    const end = pointAt(toDeg, r);
    const largeArc = Math.abs(toDeg - fromDeg) > 180 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
  };

  const totalSpanDeg = endAngle - startAngle;
  const totalArcLen = (totalSpanDeg * Math.PI * radius) / 180;
  const dashOffset = totalArcLen * (unset ? 1 : 1 - drag.visualProgress);
  const currentAngle = startAngle + totalSpanDeg * (unset ? 0 : drag.visualProgress);
  const puck = pointAt(currentAngle);

  return (
    <div
      className={`${styles.sliderRoot} ${styles.arcRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="orbitalArc"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.arcCanvas}
        {...drag.handlers}
      >
        <svg viewBox="0 0 220 134" className={styles.arcSvg} aria-hidden>
          {/* 外圈档位放射刻度 */}
          {options.map((option, index) => {
            const p = indexToProgress(index, count);
            const deg = startAngle + totalSpanDeg * p;
            const inner = pointAt(deg, radius + 9);
            const outer = pointAt(deg, radius + (index === shownIndex ? 17 : 14));
            const lit = shownIndex >= 0 && index <= shownIndex;
            return (
              <line
                key={option.id}
                x1={inner.x}
                y1={inner.y}
                x2={outer.x}
                y2={outer.y}
                className={styles.arcTick}
                data-lit={lit || undefined}
                data-active={index === shownIndex || undefined}
              />
            );
          })}

          {/* 背景凹槽弧 */}
          <path d={arcPath(startAngle, endAngle)} className={styles.arcTrack} />
          {/* 能量扫掠弧 */}
          <path
            d={arcPath(startAngle, endAngle)}
            className={styles.arcFill}
            strokeDasharray={totalArcLen}
            strokeDashoffset={dashOffset}
          />
          {/* 拖拽滑块光晕 + 实心扣 */}
          <circle cx={puck.x} cy={puck.y} r={drag.dragging ? 13 : 10} className={styles.arcHalo} />
          <circle cx={puck.x} cy={puck.y} r={6.5} className={styles.arcPuck} />
          <circle cx={puck.x} cy={puck.y} r={2.5} className={styles.arcPuckCore} />
        </svg>

        <div className={styles.arcReadout}>
          <span className={styles.arcValue}>{activeLabel}</span>
          <span className={styles.arcSub}>
            {stepLabel} · {percentText(drag.visualProgress)}
          </span>
        </div>
      </div>

      <div className={styles.arcChips}>
        {options.map((option, index) => {
          const isCurrent = index === shownIndex;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.arcChip}
              data-active={isCurrent || undefined}
              onClick={() => drag.selectIndex(index)}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 6:混音台垂直推子(Studio Fader)
 * 专为模型选择器右侧窄栏(168px)优化的垂直拖拽推子:向上推高强度,带校准刻度和水平对齐光束。
 */
export function VerticalFaderSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "vertical", insetPx: 14, invert: true },
    magnetic: 0.44,
  });
  const count = options.length;
  if (count === 0) return null;

  const { active, shownIndex, unset, valuetext } = resolveSliderDisplay(drag, count, ariaLabel);
  // 推子顶部 = 最高档(index = count - 1),底部 = 最低档(index = 0)
  const fillPct = unset ? 0 : drag.visualProgress * 100;
  const reversed = [...options].map((option, index) => ({ option, index })).reverse();

  return (
    <div
      className={`${styles.sliderRoot} ${styles.faderRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="verticalFader"
      data-dragging={drag.dragging || undefined}
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-orientation="vertical"
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={valuetext}
        aria-disabled={disabled || undefined}
        className={styles.faderChannel}
        {...drag.handlers}
      >
        <div className={styles.faderGroove} aria-hidden>
          <div className={styles.faderFill} style={{ height: `${fillPct}%` }} />
        </div>

        <div className={styles.faderMarks} aria-hidden>
          {reversed.map(({ option, index }) => (
            <span
              key={option.id}
              className={styles.faderMark}
              data-lit={(shownIndex >= 0 && index <= shownIndex) || undefined}
              data-active={index === shownIndex || undefined}
            />
          ))}
        </div>

        <div className={styles.faderCapAnchor} style={{ bottom: `${fillPct}%` }} aria-hidden>
          <span className={styles.faderCap}>
            <span className={styles.faderLed} />
          </span>
        </div>
      </div>

      <div className={styles.faderLabels}>
        {reversed.map(({ option, index }) => {
          const isCurrent = index === shownIndex;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.faderRow}
              data-active={isCurrent || undefined}
              data-lit={(shownIndex >= 0 && index <= shownIndex) || undefined}
              onClick={() => drag.selectIndex(index)}
            >
              <span className={styles.faderBeam} aria-hidden />
              <span className={styles.faderRowText}>{option.label}</span>
              {!compact && (
                <span className={styles.faderRowIdx}>{String(index + 1).padStart(2, "0")}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 风格 12:极简文本列表
 * 回归经典的纯文本单选列表:点击即生效,克制清晰,适合偏好简单交互的场景。
 */
export function PlainListSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const count = options.length;
  if (count === 0) return null;

  const foundIndex = options.findIndex((item) => item.id === value);
  const unset = foundIndex < 0;
  const progress = unset ? 0 : indexToProgress(foundIndex, count);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    const radios = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]:not(:disabled)'),
    );
    if (radios.length === 0) return;
    const currentIndex = radios.findIndex((item) => item === document.activeElement);
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? radios.length - 1
          : Math.min(
              radios.length - 1,
              Math.max(
                0,
                (currentIndex < 0 ? 0 : currentIndex) + (event.key === "ArrowDown" ? 1 : -1),
              ),
            );
    const next = radios[nextIndex];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    next.focus();
  };

  return (
    <div
      className={`${styles.sliderRoot} ${styles.plainListRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, progress)}
      data-effort-variant="plainList"
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div
        role="radiogroup"
        aria-label={ariaLabel}
        className={styles.plainList}
        onKeyDown={handleKeyDown}
      >
        {options.map((option, index) => {
          const isCurrent = index === foundIndex;
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={isCurrent}
              disabled={disabled}
              tabIndex={isCurrent || (unset && index === 0) ? 0 : -1}
              data-thinking-level={option.id}
              data-active={isCurrent || undefined}
              className={styles.plainListRow}
              title={option.description}
              onClick={() => !disabled && onChange(option.id)}
            >
              <span className={styles.plainListLabel}>{option.label}</span>
              {isCurrent && (
                <Check size={14} strokeWidth={2} className={styles.plainListCheck} aria-hidden />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function StardustOrbSlider({
  options,
  value,
  onChange,
  disabled = false,
  accentColor,
  compact = false,
  ariaLabel,
}: EffortSliderProps) {
  const { t } = useTranslation();
  const [hovered, setHovered] = useState(false);
  const dark = useSurfaceDark();
  const reduced = useReducedMotion();
  const inset = compact ? 17 : 20;
  const drag = useEffortDrag({
    options,
    value,
    onChange,
    disabled,
    geometry: { kind: "horizontal", insetPx: inset },
  });
  const count = options.length;
  if (count === 0) return null;
  const { active, unset, stepLabel } = resolveSliderDisplay(drag, count, ariaLabel);
  const label = unset ? t("thinking.default") : active.label;
  const progress = drag.visualProgress;

  return (
    <div
      className={`${styles.sliderRoot} ${styles.stardustRoot}`}
      style={rootStyle(accentColor, progress, { "--orb-inset": `${inset}px` })}
      data-effort-variant="stardustOrb"
      data-unset={unset || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          {!compact && <span className={styles.stardustCaption}>{t("thinking.pick")}</span>}
          <span className={styles.activeLabel} title={unset ? undefined : active.description}>
            {label}
          </span>
        </span>
        {!unset && <span className={styles.stepPill}>{stepLabel}</span>}
      </div>
      <div
        ref={drag.trackRef}
        className={styles.stardustTrack}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? t("thinking.pick")}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={label}
        aria-disabled={disabled || undefined}
        onPointerEnter={(event) => setHovered(event.pointerType === "mouse")}
        onPointerLeave={() => setHovered(false)}
        {...drag.handlers}
      >
        <div className={styles.stardustStops} aria-hidden>
          {options.map((option, index) => (
            <span
              key={option.id}
              title={option.label}
              data-lit={(!unset && index <= drag.activeIndex) || undefined}
              style={{ left: `${indexToProgress(index, count) * 100}%` }}
            />
          ))}
        </div>
        <StardustField
          key={dark ? "dark" : "light"}
          progress={progress}
          inset={inset}
          moving={hovered || drag.dragging}
          reduced={reduced || disabled}
        />
      </div>
      {count > 1 && (
        <div className={styles.stardustEnds}>
          <button type="button" disabled={disabled} onClick={() => drag.selectIndex(0)}>
            {t("thinking.faster")}
          </button>
          <button type="button" disabled={disabled} onClick={() => drag.selectIndex(count - 1)}>
            {t("thinking.deeper")}
          </button>
        </div>
      )}
    </div>
  );
}

/** 统一分发入口:后续按 Provider 绑定 `variant` 时只需切换这一个 prop。 */
export function EffortSlider({
  variant,
  ...props
}: EffortSliderProps & { readonly variant: EffortSliderVariant }) {
  switch (variant) {
    case "capsulePill":
      return <CapsulePillSlider {...props} />;
    case "nebulaDrift":
      return <NebulaDriftSlider {...props} />;
    case "starStream":
      return <StarStreamSlider {...props} />;
    case "pixelMatrix":
      return <PixelMatrixSlider {...props} />;
    case "cutCrystal":
      return <CutCrystalSlider {...props} />;
    case "vernierDial":
      return <VernierDialSlider {...props} />;
    case "tactileRail":
      return <TactileRailSlider {...props} />;
    case "equalizer":
      return <EqualizerSlider {...props} />;
    case "plasmaBar":
      return <PlasmaBarSlider {...props} />;
    case "orbitalArc":
      return <OrbitalArcSlider {...props} />;
    case "verticalFader":
      return <VerticalFaderSlider {...props} />;
    case "plainList":
      return <PlainListSlider {...props} />;
    case "stardustOrb":
      return <StardustOrbSlider {...props} />;
  }
}
