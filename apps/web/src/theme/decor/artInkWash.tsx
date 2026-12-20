import { useId } from "react";
import type { ArtEntry } from "./art.tsx";
import styles from "./artInkWash.module.css";
import { useCellCount } from "./useCellCount.ts";

/**
 * 水墨画摆件。颜色全部取自当前主题的语义 token(墨色 = text-1/text-2/text-3,朱砂印 = accent),
 * 在浅色宣纸、深色松烟及其他任意主题上都能自然融为一体。
 */
const INK_DEEP = "var(--text-1)";
const INK_MID = "var(--text-2)";
const INK_LIGHT = "var(--text-3)";
const PAPER = "var(--bg-panel)";
const SEAL = "var(--accent)";
const SERIF = "'Songti SC','STSong','Noto Serif CJK SC','Source Han Serif SC',serif";

interface ArtProps {
  readonly size: number;
}

/** 窗口顶边横向延展的淡墨远山与烟岚剪影:贴着顶部向下柔化消融,不遮挡顶栏控件。 */
function InkMountains({ size }: ArtProps) {
  const id = useId();
  const w = 160;
  const h = 24;
  const cellWidth = (size * w) / h;
  const [root, count] = useCellCount(cellWidth);
  const farGrad = `${id}-far`;
  const nearGrad = `${id}-near`;

  return (
    <div ref={root} className={styles.row} style={{ height: size }}>
      {Array.from({ length: count }, (_, index) => (
        <svg
          key={index}
          viewBox={`0 0 ${w} ${h}`}
          width={cellWidth}
          height={size}
          className={styles.cell}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`${farGrad}-${index}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={INK_DEEP} stopOpacity="0.14" />
              <stop offset="68%" stopColor={INK_LIGHT} stopOpacity="0.06" />
              <stop offset="100%" stopColor={INK_LIGHT} stopOpacity="0" />
            </linearGradient>
            <linearGradient id={`${nearGrad}-${index}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={INK_DEEP} stopOpacity="0.22" />
              <stop offset="60%" stopColor={INK_MID} stopOpacity="0.08" />
              <stop offset="100%" stopColor={INK_MID} stopOpacity="0" />
            </linearGradient>
          </defs>
          <path
            d={
              index % 2 === 0
                ? "M0 0 H160 V13 Q138 19 116 11 T68 15 Q42 8 20 14 L0 12 Z"
                : "M0 0 H160 V12 Q132 18 104 12 T52 16 Q26 10 0 13 Z"
            }
            fill={`url(#${farGrad}-${index})`}
          />
          <path
            d={
              index % 2 === 0
                ? "M0 0 H160 V7 Q140 13 118 8 T74 11 Q46 5 18 9 L0 7 Z"
                : "M0 0 H160 V8 Q134 5 106 11 T56 7 Q28 12 0 7 Z"
            }
            fill={`url(#${nearGrad}-${index})`}
          />
          {index % 3 === 1 && (
            <g stroke={INK_MID} strokeWidth="0.9" strokeLinecap="round" fill="none" opacity="0.34">
              <path d="M92 14.5 Q94.5 12.6 97 14.3 Q99.5 12.6 102 14.5" />
              <path d="M104 17 Q105.8 15.8 107.6 16.9 Q109.4 15.8 111.2 17" />
            </g>
          )}
        </svg>
      ))}
    </div>
  );
}

/** 朱砂阴文闲章「墨」:落在侧栏右上角,呼应水墨画落款印。 */
function InkSeal({ size }: ArtProps) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="2.6" fill={SEAL} opacity="0.92" />
      <rect
        x="4"
        y="4"
        width="16"
        height="16"
        rx="1.5"
        fill="none"
        stroke={PAPER}
        strokeWidth="0.95"
        opacity="0.72"
      />
      <text
        x="12"
        y="16.3"
        textAnchor="middle"
        fill={PAPER}
        fontSize="12"
        fontWeight="700"
        fontFamily={SERIF}
        opacity="0.95"
      >
        墨
      </text>
    </svg>
  );
}

/** 幽篁墨竹:两竿细竹配浓淡竹叶,随微风轻轻摇曳。 */
function InkBamboo({ size }: ArtProps) {
  return (
    <svg viewBox="0 0 36 40" height={size} width={(size * 36) / 40} aria-hidden="true">
      <g className={styles.swayAlt} opacity="0.48">
        <path
          d="M24 39 Q23.2 26 25.5 12"
          fill="none"
          stroke={INK_LIGHT}
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <line x1="22.8" y1="27" x2="25.8" y2="26.6" stroke={INK_MID} strokeWidth="1.1" />
        <line x1="23.6" y1="18" x2="26.4" y2="17.8" stroke={INK_MID} strokeWidth="1" />
        <path d="M24.6 17.5 Q30 13.5 34.5 15 Q29.5 17 24.6 18.2 Z" fill={INK_LIGHT} />
        <path d="M25.2 12.5 Q29 7.5 33 8 Q29.2 10.8 25.2 13.4 Z" fill={INK_LIGHT} />
        <path d="M24 22.5 Q18.5 19.5 15.5 21.8 Q19.5 22.8 24 23.2 Z" fill={INK_LIGHT} />
      </g>
      <g className={styles.sway}>
        <path
          d="M14 39 Q14.8 24 12.5 8"
          fill="none"
          stroke={INK_DEEP}
          strokeWidth="1.9"
          strokeLinecap="round"
          opacity="0.82"
        />
        <line
          x1="12.2"
          y1="29.5"
          x2="16.2"
          y2="29.1"
          stroke={INK_DEEP}
          strokeWidth="1.3"
          opacity="0.9"
        />
        <line
          x1="12"
          y1="19.5"
          x2="15.6"
          y2="19.1"
          stroke={INK_DEEP}
          strokeWidth="1.2"
          opacity="0.88"
        />
        <path d="M13.6 19 Q7.5 15 3 17.5 Q8.2 19 13.6 19.8 Z" fill={INK_DEEP} opacity="0.82" />
        <path d="M13.4 18.4 Q19 13.5 24 15 Q18.8 17.2 13.4 19.2 Z" fill={INK_MID} opacity="0.72" />
        <path
          d="M12.8 11.5 Q7.2 7.5 4.2 10.4 Q8.4 11.6 12.8 12.3 Z"
          fill={INK_DEEP}
          opacity="0.78"
        />
        <path d="M12.6 9.5 Q16.5 4 21 5.2 Q16.8 7.6 12.6 10.3 Z" fill={INK_DEEP} opacity="0.85" />
        <path
          d="M14.2 28.5 Q19.5 25.5 23.2 27.6 Q18.8 29 14.2 29.3 Z"
          fill={INK_MID}
          opacity="0.62"
        />
      </g>
    </svg>
  );
}

/** 远山孤舟小景:层叠淡墨峰峦、留白水波与一叶扁舟,右上角点一枚微小朱砂印。 */
function InkPeak({ size }: ArtProps) {
  const id = useId();
  const peakGrad = `${id}-peak`;
  return (
    <svg viewBox="0 0 44 36" height={size} width={(size * 44) / 36} aria-hidden="true">
      <defs>
        <linearGradient id={peakGrad} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={INK_DEEP} stopOpacity="0.85" />
          <stop offset="75%" stopColor={INK_MID} stopOpacity="0.32" />
          <stop offset="100%" stopColor={INK_LIGHT} stopOpacity="0.06" />
        </linearGradient>
      </defs>
      <circle cx="33.5" cy="9.5" r="3.4" fill={INK_LIGHT} opacity="0.22" className={styles.mist} />
      <rect x="37" y="5" width="3.8" height="3.8" rx="0.7" fill={SEAL} opacity="0.88" />
      <path d="M2 27 Q11 11 18 17 Q25 6 33 16 Q38 12 42 27 Z" fill={INK_LIGHT} opacity="0.26" />
      <path d="M1 28 Q9 14 16.5 19.5 Q22 12 29 28 Z" fill={`url(#${peakGrad})`} />
      <g opacity="0.84">
        <path d="M26 28.6 Q31.5 30.8 37.5 28.4 L35.8 30.2 Q31.5 31.3 27.6 30.1 Z" fill={INK_DEEP} />
        <path d="M31.6 25.4 L30.2 28.8 L33.2 28.8 Z" fill={INK_MID} />
        <line
          x1="28.6"
          y1="27.8"
          x2="25.8"
          y2="30.6"
          stroke={INK_DEEP}
          strokeWidth="0.9"
          strokeLinecap="round"
        />
      </g>
      <g stroke={INK_LIGHT} strokeWidth="0.9" strokeLinecap="round" opacity="0.36">
        <line x1="6" y1="31.5" x2="21" y2="31.5" />
        <line x1="15" y1="33.8" x2="36" y2="33.8" />
      </g>
    </svg>
  );
}

export const INK_WASH_ART: Readonly<Record<string, ArtEntry>> = {
  "ink-mountains": { Component: InkMountains, size: 22 },
  "ink-seal": { Component: InkSeal, size: 20 },
  "ink-bamboo": { Component: InkBamboo, size: 36 },
  "ink-peak": { Component: InkPeak, size: 34 },
};
