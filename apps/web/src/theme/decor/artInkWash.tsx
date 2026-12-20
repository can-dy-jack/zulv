import { useId } from "react";
import type { ArtEntry } from "./art.tsx";
import styles from "./artInkWash.module.css";

/**
 * 水墨画摆件。遵循传统国画「折枝出角 + 远山留白 + 落款用印」构图，不再套用圣诞的顶边横串与按钮斜帽。
 * 颜色全部取自当前主题语义 token(焦/重/淡墨 = text-1/text-2/text-3, 朱砂印 = accent), 叠加任意明暗主题都和谐自然。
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

/** 窗口右上角折枝墨竹寒梅:从画框右上角斜探而出，兼有焦淡枯笔、撇叶「个/介」竹影与三两点朱砂梅蕊。 */
function InkBranch({ size }: ArtProps) {
  const id = useId();
  const washId = `${id}-wash`;
  const blurId = `${id}-blur`;
  const w = 224;
  const h = 118;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} height={size} width={(size * w) / h} aria-hidden="true">
      <defs>
        <radialGradient id={washId} cx="88%" cy="10%" r="72%">
          <stop offset="0%" stopColor={INK_DEEP} stopOpacity="0.11" />
          <stop offset="55%" stopColor={INK_LIGHT} stopOpacity="0.04" />
          <stop offset="100%" stopColor={INK_LIGHT} stopOpacity="0" />
        </radialGradient>
        <filter id={blurId} x="-15%" y="-15%" width="130%" height="130%">
          <feGaussianBlur stdDeviation="2.6" />
        </filter>
      </defs>

      {/* 右上淡墨云气晕染 */}
      <ellipse
        cx="194"
        cy="18"
        rx="68"
        ry="38"
        fill={`url(#${washId})`}
        filter={`url(#${blurId})`}
      />

      {/* 远景淡墨虚枝与疏叶 */}
      <g className={styles.branchSlow} opacity="0.32">
        <path
          d="M224 14 C194 24 166 36 132 54 C112 64 96 72 78 79"
          fill="none"
          stroke={INK_LIGHT}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <path d="M168 35 Q150 48 136 62 Q153 50 170 37 Z" fill={INK_LIGHT} />
        <path d="M148 45 Q128 42 110 49 Q130 46 150 47 Z" fill={INK_LIGHT} />
        <path d="M126 56 Q108 66 94 79 Q112 68 128 58 Z" fill={INK_LIGHT} />
        <path d="M186 27 Q174 44 166 60 Q177 45 189 29 Z" fill={INK_LIGHT} />
      </g>

      {/* 主干墨梅与撇叶墨竹:从右上角斜出，笔锋由粗渐细 */}
      <g className={styles.branchSway}>
        {/* 枯笔梅枝主干 */}
        <path
          d="M224 4 C205 11 190 19 172 24 C154 29 144 38 126 42 C108 46 92 54 68 58"
          fill="none"
          stroke={INK_DEEP}
          strokeWidth="2.4"
          strokeLinecap="round"
          opacity="0.58"
        />
        {/* 折出分枝 */}
        <path
          d="M174 23 C164 35 152 49 138 66 C130 76 122 84 114 91"
          fill="none"
          stroke={INK_DEEP}
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity="0.48"
        />
        <path
          d="M132 41 C116 32 102 26 86 23"
          fill="none"
          stroke={INK_MID}
          strokeWidth="1.15"
          strokeLinecap="round"
          opacity="0.45"
        />
        <path
          d="M196 14 C190 30 186 44 185 60"
          fill="none"
          stroke={INK_MID}
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity="0.42"
        />

        {/* 「个」字与「介」字写意竹叶 */}
        <g fill={INK_DEEP} opacity="0.52">
          <path d="M195 15 Q176 26 160 40 Q179 29 197 17 Z" />
          <path d="M195 16 Q186 35 182 54 Q190 36 198 18 Z" />
          <path d="M196 17 Q204 34 210 50 Q201 34 194 18 Z" opacity="0.72" />

          <path d="M150 45 Q130 50 112 60 Q133 54 152 47 Z" />
          <path d="M148 46 Q137 64 130 81 Q142 65 151 48 Z" opacity="0.82" />
          <path d="M146 47 Q154 64 160 77 Q151 63 144 48 Z" opacity="0.6" />

          <path d="M106 49 Q88 53 70 63 Q90 56 108 51 Z" opacity="0.78" />
          <path d="M104 50 Q94 64 88 77 Q98 65 107 52 Z" opacity="0.62" />
        </g>

        {/* 几枚极克制的朱砂寒梅点红，打破纯墨单调 */}
        <g>
          <circle cx="122" cy="36" r="3.1" fill={SEAL} opacity="0.72" />
          <circle cx="122" cy="36" r="1.1" fill={PAPER} opacity="0.8" />

          <circle cx="96" cy="25" r="2.4" fill={SEAL} opacity="0.64" />
          <circle cx="96" cy="25" r="0.8" fill={PAPER} opacity="0.78" />

          <circle cx="135" cy="70" r="2.6" fill={SEAL} opacity="0.68" />
          <circle cx="135" cy="70" r="0.9" fill={PAPER} opacity="0.78" />

          <circle cx="76" cy="56" r="1.9" fill={SEAL} opacity="0.58" />
        </g>
      </g>
    </svg>
  );
}

/** 窗口右下角远山烟岚孤舟与朱砂落款印:写意层峦、云气留白、一叶扁舟，右上空白处落一枚端正朱砂闲章「墨」。 */
function InkShanshuiCorner({ size }: ArtProps) {
  const id = useId();
  const farGrad = `${id}-far`;
  const nearGrad = `${id}-near`;
  const mistBlur = `${id}-mist`;
  const w = 236;
  const h = 94;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} height={size} width={(size * w) / h} aria-hidden="true">
      <defs>
        <linearGradient id={farGrad} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={INK_DEEP} stopOpacity="0.22" />
          <stop offset="68%" stopColor={INK_LIGHT} stopOpacity="0.07" />
          <stop offset="100%" stopColor={INK_LIGHT} stopOpacity="0" />
        </linearGradient>
        <linearGradient id={nearGrad} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={INK_DEEP} stopOpacity="0.44" />
          <stop offset="64%" stopColor={INK_MID} stopOpacity="0.14" />
          <stop offset="100%" stopColor={INK_LIGHT} stopOpacity="0" />
        </linearGradient>
        <filter id={mistBlur} x="-10%" y="-10%" width="120%" height="120%">
          <feGaussianBlur stdDeviation="2.4" />
        </filter>
      </defs>

      {/* 淡墨远月/微岚 */}
      <circle cx="176" cy="24" r="11" fill={INK_LIGHT} opacity="0.12" className={styles.mist} />

      {/* 远山淡墨 */}
      <path
        d="M28 84 C62 56 84 48 108 56 C132 64 152 28 182 22 C204 18 218 34 234 42 L234 84 Z"
        fill={`url(#${farGrad})`}
        filter={`url(#${mistBlur})`}
      />

      {/* 近峰浓墨 */}
      <path
        d="M114 84 C140 58 160 50 180 58 C198 65 212 36 234 32 L234 84 Z"
        fill={`url(#${nearGrad})`}
      />

      {/* 孤舟与渔翁剪影 */}
      <g opacity="0.54">
        <path d="M68 74.5 Q81 78.5 96 74.2 L92 77.2 Q81 79.6 71.5 77.1 Z" fill={INK_DEEP} />
        <path d="M81 67.5 L78.2 74.6 L84.8 74.6 Z" fill={INK_MID} />
        <line
          x1="74.5"
          y1="72.4"
          x2="66.5"
          y2="78.8"
          stroke={INK_DEEP}
          strokeWidth="0.95"
          strokeLinecap="round"
        />
      </g>

      {/* 留白江面水纹 */}
      <g stroke={INK_LIGHT} strokeLinecap="round" opacity="0.28">
        <line x1="22" y1="81" x2="108" y2="81" strokeWidth="1" />
        <line x1="56" y1="86" x2="168" y2="86" strokeWidth="0.85" />
        <line x1="120" y1="90.5" x2="216" y2="90.5" strokeWidth="0.7" />
      </g>

      {/* 远雁两笔 */}
      <g stroke={INK_MID} strokeWidth="1" strokeLinecap="round" fill="none" opacity="0.32">
        <path d="M126 24 Q129.5 20.8 133 23.6 Q136.5 20.8 140 24" />
        <path d="M142 30 Q144.8 27.6 147.6 29.6 Q150.4 27.6 153.2 30" />
      </g>

      {/* 右上留白处落一枚端正朱砂阴文闲章「墨」 */}
      <g transform="translate(208 8)">
        <rect x="0" y="0" width="18" height="18" rx="2.2" fill={SEAL} opacity="0.84" />
        <rect
          x="2"
          y="2"
          width="14"
          height="14"
          rx="1.2"
          fill="none"
          stroke={PAPER}
          strokeWidth="0.85"
          opacity="0.76"
        />
        <text
          x="9"
          y="12.6"
          textAnchor="middle"
          fill={PAPER}
          fontSize="10.5"
          fontWeight="700"
          fontFamily={SERIF}
          opacity="0.96"
        >
          墨
        </text>
      </g>
    </svg>
  );
}

/** 幽篁墨竹:两竿细竹配浓淡撇叶，置于侧栏底角轻盈呼应，微风轻摇。 */
function InkBamboo({ size }: ArtProps) {
  return (
    <svg viewBox="0 0 34 38" height={size} width={(size * 34) / 38} aria-hidden="true">
      <g className={styles.swayAlt} opacity="0.36">
        <path
          d="M23 37 Q22.4 25 24.5 11"
          fill="none"
          stroke={INK_LIGHT}
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <line x1="21.8" y1="26" x2="24.8" y2="25.6" stroke={INK_MID} strokeWidth="1" />
        <line x1="22.6" y1="17" x2="25.4" y2="16.8" stroke={INK_MID} strokeWidth="0.95" />
        <path d="M23.6 16.5 Q28.8 12.6 33 14.2 Q28.2 16 23.6 17.2 Z" fill={INK_LIGHT} />
        <path d="M24.2 11.6 Q27.8 6.8 31.6 7.4 Q28 10 24.2 12.4 Z" fill={INK_LIGHT} />
        <path d="M23 21.5 Q17.8 18.6 14.8 20.8 Q18.8 21.8 23 22.2 Z" fill={INK_LIGHT} />
      </g>
      <g className={styles.sway}>
        <path
          d="M13.5 37 Q14.2 23 12 7"
          fill="none"
          stroke={INK_DEEP}
          strokeWidth="1.8"
          strokeLinecap="round"
          opacity="0.7"
        />
        <line
          x1="11.8"
          y1="28"
          x2="15.6"
          y2="27.6"
          stroke={INK_DEEP}
          strokeWidth="1.2"
          opacity="0.78"
        />
        <line
          x1="11.6"
          y1="18.2"
          x2="15"
          y2="17.8"
          stroke={INK_DEEP}
          strokeWidth="1.15"
          opacity="0.76"
        />
        <path d="M13.1 17.8 Q7.2 14 2.8 16.4 Q7.8 17.8 13.1 18.6 Z" fill={INK_DEEP} opacity="0.7" />
        <path d="M12.9 17.2 Q18.2 12.6 23 14 Q18 16.2 12.9 18 Z" fill={INK_MID} opacity="0.62" />
        <path d="M12.3 10.6 Q7 6.8 4 9.5 Q8 10.7 12.3 11.4 Z" fill={INK_DEEP} opacity="0.68" />
        <path d="M12.1 8.6 Q15.8 3.4 20.2 4.6 Q16.2 7 12.1 9.4 Z" fill={INK_DEEP} opacity="0.74" />
      </g>
    </svg>
  );
}

export const INK_WASH_ART: Readonly<Record<string, ArtEntry>> = {
  "ink-branch": { Component: InkBranch, size: 118 },
  "ink-shanshui-corner": { Component: InkShanshuiCorner, size: 94 },
  "ink-bamboo": { Component: InkBamboo, size: 32 },
};
