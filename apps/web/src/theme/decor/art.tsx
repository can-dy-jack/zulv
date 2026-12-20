import { useEffect, useRef, useState, type CSSProperties, type ReactElement } from "react";
import styles from "./art.module.css";

/**
 * 摆件插画库:装饰预设里的 `OrnamentDecor.art` 用 id 引用这里的条目。
 * 颜色取主题 token(红 = accent、绿 = success、金 = warning、冰蓝 = link),所以换主题或换强调色,摆件跟着变;
 * 唯一固定的是雪白,带一圈淡边,浅色底上也看得清。新增插画 = 写一个组件,登记进 `ART`。
 */

interface ArtProps {
  readonly size: number;
}

interface ArtEntry {
  readonly Component: (props: ArtProps) => ReactElement;
  /** 不指定 `size` 时的高度,px。 */
  readonly size: number;
}

const GREEN = "var(--success)";
const GREEN_DARK = "color-mix(in srgb, var(--success) 62%, black)";
const TRUNK = "color-mix(in srgb, var(--warning) 35%, black)";
const SNOW = "#f4f6f8";
const SNOW_EDGE = "color-mix(in srgb, var(--text-1) 22%, transparent)";

function ChristmasTree({ size }: ArtProps) {
  return (
    <svg viewBox="0 0 32 40" height={size} width={(size * 32) / 40} aria-hidden="true">
      <rect x="13" y="33" width="6" height="6" rx="1" fill={TRUNK} />
      <polygon points="16,18 30,34 2,34" fill={GREEN_DARK} />
      <polygon points="16,11 27,25 5,25" fill={GREEN} />
      <polygon points="16,6 24,16 8,16" fill={`color-mix(in srgb, ${GREEN} 80%, white)`} />
      <circle cx="12.5" cy="22" r="1.7" fill="var(--accent)" className={styles.twinkle} />
      <circle cx="19.5" cy="27.5" r="1.7" fill="var(--warning)" className={styles.twinkleLate} />
      <circle cx="9.5" cy="31" r="1.5" fill="var(--link)" className={styles.twinkleLater} />
      <circle cx="22.5" cy="31.5" r="1.5" fill="var(--accent)" className={styles.twinkleLate} />
      <circle cx="16" cy="15" r="1.4" fill="var(--warning)" className={styles.twinkle} />
      <polygon
        className={styles.star}
        points="16,0.4 16.85,2.83 19.42,2.89 17.38,4.45 18.12,6.91 16,5.45 13.88,6.91 14.62,4.45 12.58,2.89 15.15,2.83"
        fill="var(--warning)"
      />
    </svg>
  );
}

function SantaHat({ size }: ArtProps) {
  return (
    <svg viewBox="0 0 32 28" height={size} width={(size * 32) / 28} aria-hidden="true">
      <path
        d="M4 22 C5 12 10 5 18 4 C22 3.5 26 5 27.5 11 C28 14 26.5 18 26 22 Z"
        fill="var(--accent)"
      />
      <path
        d="M4 22 C5 12 10 5 18 4 C14 8 12 14 12 22 Z"
        fill="color-mix(in srgb, var(--accent) 70%, black)"
        opacity="0.45"
      />
      <rect
        x="2"
        y="19.5"
        width="26"
        height="6.5"
        rx="3.25"
        fill={SNOW}
        stroke={SNOW_EDGE}
        strokeWidth="0.6"
      />
      <circle cx="27.5" cy="10.5" r="3.4" fill={SNOW} stroke={SNOW_EDGE} strokeWidth="0.6" />
    </svg>
  );
}

const BULB_COLORS = ["var(--accent)", "var(--warning)", "var(--success)", "var(--link)"] as const;
const BULB_SPACING = 56;

/** 一格:56px 宽的一段电线和一个灯泡。整条灯串由这一格横向重复。 */
function Bulb({ index, height }: { readonly index: number; readonly height: number }) {
  const style = {
    "--bulb": BULB_COLORS[index % BULB_COLORS.length]!,
    animationDelay: `${(index * 0.37) % 2.4}s`,
  } as CSSProperties;
  return (
    <svg
      viewBox="0 0 56 18"
      width={BULB_SPACING}
      height={height}
      className={styles.bulbCell}
      aria-hidden="true"
    >
      <path
        d="M0 1.5 Q28 11 56 1.5"
        fill="none"
        stroke="color-mix(in srgb, var(--text-3) 70%, transparent)"
        strokeWidth="1"
      />
      <rect x="26.5" y="6.2" width="3" height="2.6" rx="0.6" fill="var(--text-3)" />
      <ellipse cx="28" cy="12.4" rx="2.7" ry="3.5" className={styles.bulb} style={style} />
    </svg>
  );
}

/** 横跨整个容器的彩灯串;格数跟着容器宽度走。 */
function LightString({ size }: ArtProps) {
  const root = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  useEffect(() => {
    const element = root.current;
    if (element === null) return;
    const update = () => setCount(Math.ceil(element.clientWidth / BULB_SPACING));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={root} className={styles.lightString} style={{ height: size }}>
      {Array.from({ length: count }, (_, index) => (
        <Bulb key={index} index={index} height={size} />
      ))}
    </div>
  );
}

export const ART: Readonly<Record<string, ArtEntry>> = {
  "christmas-tree": { Component: ChristmasTree, size: 38 },
  "santa-hat": { Component: SantaHat, size: 22 },
  "light-string": { Component: LightString, size: 18 },
};
