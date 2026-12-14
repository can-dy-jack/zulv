import type { CSSProperties } from "react";
import { indexToProgress } from "./dragMath.ts";
import styles from "./EffortSliders.module.css";
import type { EffortSliderProps, EffortSliderVariant } from "./types.ts";
import { useEffortDrag } from "./useEffortDrag.ts";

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

/**
 * 风格 1:触感刻度轨(Claude Code 风格)
 * 凹槽轨道 + 能量填充条 + 磁吸圆钮 + 拖拽时悬浮气泡读数 + 呼吸光晕。
 */
export function ClaudeRailSlider({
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
  const active = drag.activeOption!;

  return (
    <div
      className={`${styles.sliderRoot} ${styles.claudeRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="claudeRail"
      data-dragging={drag.dragging || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span
            className={styles.claudeOrb}
            style={{ opacity: 0.35 + drag.visualProgress * 0.65 }}
            aria-hidden
          />
          <span className={styles.activeLabel}>{active.label}</span>
        </span>
        <span className={styles.stepPill}>
          {drag.activeIndex + 1}/{count}
        </span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={active.label}
        aria-disabled={disabled || undefined}
        className={styles.claudeTrackHit}
        {...drag.handlers}
      >
        <div className={styles.claudeTrack}>
          <div className={styles.claudeFill} style={{ width: `${pct}%` }} />
          {options.map((option, index) => {
            const pos = indexToProgress(index, count) * 100;
            const passed = index <= drag.activeIndex;
            return (
              <span
                key={option.id}
                className={styles.claudeDetent}
                data-passed={passed || undefined}
                data-active={index === drag.activeIndex || undefined}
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
          const isCurrent = index === drag.activeIndex;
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
 * 风格 2:游标标尺(Codex 精密仪器风格)
 * 微米级细分刻度窗 + 高斯波纹抬升点亮 + 等宽遥测读数 + 机械游标卡尺滑块。
 */
export function CodexDialSlider({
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

  const active = drag.activeOption!;
  const pct = drag.visualProgress * 100;
  // 每两档之间插 4 道细分刻度,形成游标卡尺密度
  const subPerStep = compact ? 3 : 4;
  const totalTicks = count === 1 ? 1 : (count - 1) * subPerStep + 1;

  return (
    <div
      className={`${styles.sliderRoot} ${styles.codexRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="codexDial"
      data-dragging={drag.dragging || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.codexBadge}>{String(drag.activeIndex + 1).padStart(2, "0")}</span>
          <span className={styles.activeLabel}>{active.label}</span>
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
        aria-valuetext={active.label}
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
            const proximity = Math.exp(-(distance * distance) / 0.012);
            const baseHeight = isMajor ? 46 : 26;
            const heightPct = Math.min(92, baseHeight + proximity * (isMajor ? 44 : 36));
            const lit = pos <= drag.visualProgress + 0.015;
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
          const isCurrent = index === drag.activeIndex;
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

  const active = drag.activeOption!;

  return (
    <div
      className={`${styles.sliderRoot} ${styles.eqRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="equalizer"
      data-dragging={drag.dragging || undefined}
      data-disabled={disabled || undefined}
    >
      <div className={styles.metaRow}>
        <span className={styles.activeGroup}>
          <span className={styles.activeLabel}>{active.label}</span>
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
        aria-valuetext={active.label}
        aria-disabled={disabled || undefined}
        className={styles.eqStage}
        {...drag.handlers}
      >
        {options.map((option, index) => {
          const heightPct = count === 1 ? 72 : 26 + (index / (count - 1)) * 74;
          const isCurrent = index === drag.activeIndex;
          const isLit = index <= drag.activeIndex;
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

  const active = drag.activeOption!;
  const slotWidthPct = 100 / count;
  const thumbLeftPct = drag.visualProgress * (100 - slotWidthPct);
  const stretchX = drag.dragging ? 1 + Math.min(0.14, Math.abs(drag.velocity) * 0.16) : 1;
  const spinSec = Math.max(1.4, 8 - drag.visualProgress * 6.4);
  const isOff = active.id === "off";

  return (
    <div
      className={`${styles.sliderRoot} ${styles.plasmaRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="plasmaBar"
      data-dragging={drag.dragging || undefined}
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
          <span className={styles.activeLabel}>{active.label}</span>
        </span>
        <span className={styles.stepPill}>
          {drag.activeIndex + 1}/{count}
        </span>
      </div>

      <div
        ref={drag.trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={ariaLabel ?? active.label}
        aria-valuemin={0}
        aria-valuemax={count - 1}
        aria-valuenow={drag.activeIndex}
        aria-valuetext={active.label}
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
              const isCurrent = index === drag.activeIndex;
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

  const active = drag.activeOption!;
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
  const dashOffset = totalArcLen * (1 - drag.visualProgress);
  const currentAngle = startAngle + totalSpanDeg * drag.visualProgress;
  const puck = pointAt(currentAngle);

  return (
    <div
      className={`${styles.sliderRoot} ${styles.arcRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="orbitalArc"
      data-dragging={drag.dragging || undefined}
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
        aria-valuetext={active.label}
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
            const outer = pointAt(deg, radius + (index === drag.activeIndex ? 17 : 14));
            const lit = index <= drag.activeIndex;
            return (
              <line
                key={option.id}
                x1={inner.x}
                y1={inner.y}
                x2={outer.x}
                y2={outer.y}
                className={styles.arcTick}
                data-lit={lit || undefined}
                data-active={index === drag.activeIndex || undefined}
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
          <span className={styles.arcValue}>{active.label}</span>
          <span className={styles.arcSub}>
            {drag.activeIndex + 1}/{count} · {percentText(drag.visualProgress)}
          </span>
        </div>
      </div>

      <div className={styles.arcChips}>
        {options.map((option, index) => {
          const isCurrent = index === drag.activeIndex;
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

  const active = drag.activeOption!;
  // 推子顶部 = 最高档(index = count - 1),底部 = 最低档(index = 0)
  const fillPct = drag.visualProgress * 100;
  const reversed = [...options].map((option, index) => ({ option, index })).reverse();

  return (
    <div
      className={`${styles.sliderRoot} ${styles.faderRoot} ${compact ? styles.compact : ""}`}
      style={rootStyle(accentColor, drag.visualProgress)}
      data-effort-variant="verticalFader"
      data-dragging={drag.dragging || undefined}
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
        aria-valuetext={active.label}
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
              data-lit={index <= drag.activeIndex || undefined}
              data-active={index === drag.activeIndex || undefined}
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
          const isCurrent = index === drag.activeIndex;
          return (
            <button
              key={option.id}
              type="button"
              disabled={disabled}
              className={styles.faderRow}
              data-active={isCurrent || undefined}
              data-lit={index <= drag.activeIndex || undefined}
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

/** 统一分发入口:后续按 Provider 绑定 `variant` 时只需切换这一个 prop。 */
export function EffortSlider({
  variant,
  ...props
}: EffortSliderProps & { readonly variant: EffortSliderVariant }) {
  switch (variant) {
    case "claudeRail":
      return <ClaudeRailSlider {...props} />;
    case "codexDial":
      return <CodexDialSlider {...props} />;
    case "equalizer":
      return <EqualizerSlider {...props} />;
    case "plasmaBar":
      return <PlasmaBarSlider {...props} />;
    case "orbitalArc":
      return <OrbitalArcSlider {...props} />;
    case "verticalFader":
      return <VerticalFaderSlider {...props} />;
  }
}
