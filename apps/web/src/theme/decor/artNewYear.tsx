import type { ReactNode } from "react";
import type { ArtEntry } from "./art.tsx";
import styles from "./artNewYear.module.css";

/**
 * 春节摆件。采用中式年节原生的「右侧竖挂（宫灯/中国结/春条）+ 右下祥云角景 + 侧栏单枚吉物」构图，
 * 不再沿用圣诞的顶部横拉彩灯串与按钮斜戴圣诞帽。
 * 颜色为固定的大红与鎏金，不取主题 token，确保任意主题上都喜庆端正。
 */
const RED = "#d7191f";
const RED_DEEP = "#9e0d14";
const RED_LIGHT = "#ee3b3b";
const GOLD = "#f8c53a";
const GOLD_DEEP = "#c48310";
const GOLD_LIGHT = "#ffe494";
const CREAM = "#fff3d8";
const CREAM_EDGE = "#e3c88f";
const INK = "#4a0d10";
const SERIF = "'Songti SC','STSong','Noto Serif CJK SC','Source Han Serif SC',serif";

interface ArtProps {
  readonly size: number;
}

function Svg({
  w,
  h,
  size,
  children,
}: {
  readonly w: number;
  readonly h: number;
  readonly size: number;
  readonly children: ReactNode;
}) {
  return (
    <svg viewBox={`0 0 ${w} ${h}`} height={size} width={(size * w) / h} aria-hidden="true">
      {children}
    </svg>
  );
}

/** 祥云托底:柔和的金线勾边云纹，用于把右下角年画各元素自然拢成一幅完整小景。 */
function AuspiciousClouds({ x = 0, y = 0 }: { readonly x?: number; readonly y?: number }) {
  return (
    <g transform={`translate(${x} ${y})`} opacity="0.72">
      <path
        d="M8 18 C14 10 26 9 33 14 C39 8 53 7 62 13 C70 9 84 10 92 16 C98 12 108 13 114 18"
        fill="none"
        stroke={GOLD}
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M16 22 C24 17 36 17 44 21 C54 16 68 16 78 21 C86 18 96 18 104 22"
        fill="none"
        stroke={GOLD_DEEP}
        strokeWidth="1.1"
        strokeLinecap="round"
        opacity="0.75"
      />
    </g>
  );
}

/** 铜钱:圆形方孔,`r` 为半径,中心在原点。 */
function CoinShape({ r }: { readonly r: number }) {
  const hole = r * 0.58;
  return (
    <>
      <path
        fillRule="evenodd"
        fill={GOLD}
        d={`M${-r} 0 A${r} ${r} 0 0 1 ${r} 0 A${r} ${r} 0 0 1 ${-r} 0 Z M${-hole / 2} ${-hole / 2} h${hole} v${hole} h${-hole} Z`}
      />
      <circle r={r * 0.78} fill="none" stroke={GOLD_DEEP} strokeWidth={r * 0.1} />
      <rect
        x={-hole / 2}
        y={-hole / 2}
        width={hole}
        height={hole}
        fill="none"
        stroke={GOLD_DEEP}
        strokeWidth={r * 0.1}
      />
      <path
        d={`M${-r * 0.62} ${-r * 0.35} A${r * 0.72} ${r * 0.72} 0 0 1 ${-r * 0.1} ${-r * 0.7}`}
        fill="none"
        stroke={GOLD_LIGHT}
        strokeWidth={r * 0.12}
        strokeLinecap="round"
      />
    </>
  );
}

/** 福字菱形,32×32,福字倒着写("福到了")。 */
function FuShape() {
  return (
    <>
      <polygon points="16,1.5 30.5,16 16,30.5 1.5,16" fill={RED} stroke={GOLD} strokeWidth="1.4" />
      <polygon
        points="16,5.5 26.5,16 16,26.5 5.5,16"
        fill="none"
        stroke={GOLD_DEEP}
        strokeWidth="0.6"
        opacity="0.85"
      />
      <text
        x="16"
        y="16.5"
        textAnchor="middle"
        dominantBaseline="central"
        fontSize="13"
        fontWeight="700"
        fill={GOLD}
        fontFamily={SERIF}
        transform="rotate(180 16 16)"
      >
        福
      </text>
    </>
  );
}

/** 右侧垂挂:单盏大红长穗灯笼(金云挂环 + 饱满灯身「春」字菱纹 + 长流苏，轻轻摇曳)。 */
function HangingLantern({ size }: ArtProps) {
  return (
    <Svg w={44} h={98} size={size}>
      <g className={styles.swing}>
        <circle cx="22" cy="3.5" r="2.2" fill="none" stroke={GOLD} strokeWidth="1.2" />
        <line x1="22" y1="5.7" x2="22" y2="14" stroke={GOLD_DEEP} strokeWidth="1.3" />
        <polygon
          points="22,10.5 25,13.5 22,16.5 19,13.5"
          fill={RED}
          stroke={GOLD}
          strokeWidth="0.8"
        />
        <rect
          x="14.5"
          y="16.5"
          width="15"
          height="4.4"
          rx="1.2"
          fill={GOLD}
          stroke={GOLD_DEEP}
          strokeWidth="0.6"
        />
        <ellipse cx="22" cy="39.5" rx="17.5" ry="19" fill={RED} />
        <path
          d="M22 20.5 C14 25.5 14 53.5 22 58.5 C30 53.5 30 25.5 22 20.5 Z"
          fill={RED_LIGHT}
          opacity="0.52"
        />
        <path
          d="M22 20.5 C9 26.5 9 52.5 22 58.5 M22 20.5 C35 26.5 35 52.5 22 58.5 M22 20.5 V58.5"
          fill="none"
          stroke={RED_DEEP}
          strokeWidth="0.95"
        />
        <polygon
          points="22,30 30,39.5 22,49 14,39.5"
          fill={RED_DEEP}
          stroke={GOLD}
          strokeWidth="0.9"
          opacity="0.92"
        />
        <text
          x="22"
          y="40"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="10.5"
          fontWeight="700"
          fill={GOLD_LIGHT}
          fontFamily={SERIF}
        >
          春
        </text>
        <rect
          x="14.5"
          y="57.5"
          width="15"
          height="4.4"
          rx="1.2"
          fill={GOLD}
          stroke={GOLD_DEEP}
          strokeWidth="0.6"
        />
        <line x1="22" y1="62" x2="22" y2="67" stroke={GOLD_DEEP} strokeWidth="1.2" />
        <circle cx="22" cy="68.5" r="2.4" fill={GOLD} />
        <rect x="17.5" y="71" width="9" height="2.4" rx="0.9" fill={GOLD} />
        <path d="M18 73.4 H26 L28.5 95 H15.5 Z" fill={RED} />
        <path
          d="M19.5 75 L18 94 M22 75 V94 M24.5 75 L26 94"
          stroke={RED_DEEP}
          strokeWidth="0.7"
          fill="none"
        />
      </g>
    </Svg>
  );
}

/** 右侧垂挂:六角雕花宫灯(飞檐金顶、朱红窗格、双层金托与长红穗)。 */
function HangingPalaceLantern({ size }: ArtProps) {
  return (
    <Svg w={46} h={104} size={size}>
      <g className={styles.swing}>
        <circle cx="23" cy="3.5" r="2.2" fill="none" stroke={GOLD} strokeWidth="1.2" />
        <line x1="23" y1="5.7" x2="23" y2="14" stroke={GOLD_DEEP} strokeWidth="1.3" />
        <path
          d="M23 12 L39 22.5 Q34 21 31 22.5 H15 Q12 21 7 22.5 Z"
          fill={GOLD}
          stroke={GOLD_DEEP}
          strokeWidth="0.7"
        />
        <path d="M23 12 L30 22.5 H16 Z" fill={GOLD_LIGHT} opacity="0.55" />
        <rect x="9.5" y="22.5" width="27" height="2.6" rx="0.8" fill={GOLD_DEEP} />
        <path d="M11 25 H35 L33 57 H13 Z" fill={RED} />
        <path
          d="M11 25 H16.5 L15.5 57 H13 Z M35 25 H29.5 L30.5 57 H33 Z"
          fill={RED_DEEP}
          opacity="0.52"
        />
        <path
          d="M16.5 25 L15.5 57 M29.5 25 L30.5 57"
          stroke={GOLD}
          strokeWidth="1.15"
          fill="none"
        />
        <polygon points="23,32 28.5,41 23,50 17.5,41" fill={GOLD} opacity="0.92" />
        <polygon points="23,35 26,41 23,47 20,41" fill={RED} />
        <rect x="9.5" y="57" width="27" height="2.6" rx="0.8" fill={GOLD_DEEP} />
        <path d="M12.5 59.6 H33.5 L30 64.5 H16 Z" fill={GOLD} />
        <line x1="23" y1="64.5" x2="23" y2="70" stroke={GOLD_DEEP} strokeWidth="1.2" />
        <circle cx="23" cy="71.5" r="2.5" fill={GOLD} />
        <path d="M19.5 74 H26.5 L29 100 H17 Z" fill={RED} />
        <path
          d="M21 75.5 L19.8 99 M23 75.5 V99 M25 75.5 L26.2 99"
          stroke={RED_DEEP}
          strokeWidth="0.7"
          fill="none"
        />
      </g>
    </Svg>
  );
}

/** 右侧垂挂:招财双钱中国结长穗挂饰。 */
function HangingFortune({ size }: ArtProps) {
  return (
    <Svg w={38} h={100} size={size}>
      <g className={styles.swing}>
        <circle cx="19" cy="3.5" r="2.2" fill="none" stroke={GOLD} strokeWidth="1.2" />
        <line x1="19" y1="5.7" x2="19" y2="12" stroke={RED_DEEP} strokeWidth="1.4" />
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M19 13 L29 23.5 L19 34 L9 23.5 Z" stroke={RED} strokeWidth="3.2" />
          <circle cx="7.4" cy="23.5" r="3" stroke={RED} strokeWidth="2.1" />
          <circle cx="30.6" cy="23.5" r="3" stroke={RED} strokeWidth="2.1" />
          <circle cx="19" cy="36" r="2.6" stroke={RED} strokeWidth="2.1" />
          <path d="M19 18 L24 23.5 L19 29 L14 23.5 Z" stroke={RED_DEEP} strokeWidth="1.6" />
        </g>
        <circle cx="19" cy="23.5" r="2.3" fill={GOLD} />
        <line x1="19" y1="38.5" x2="19" y2="45" stroke={GOLD_DEEP} strokeWidth="1.2" />
        <g transform="translate(19 51)">
          <CoinShape r={7.5} />
        </g>
        <line x1="19" y1="58.5" x2="19" y2="63" stroke={GOLD_DEEP} strokeWidth="1.2" />
        <g transform="translate(19 69)">
          <CoinShape r={6.4} />
        </g>
        <circle cx="19" cy="77.2" r="2" fill={GOLD} />
        <path d="M15.5 79.5 H22.5 L24.5 97 H13.5 Z" fill={RED} />
        <path
          d="M17 81 L16 96 M19 81 V96 M21 81 L22 96"
          stroke={RED_DEEP}
          strokeWidth="0.65"
          fill="none"
        />
      </g>
    </Svg>
  );
}

/** 右侧垂挂:丁未贺岁竖幅挂轴春条「迎春接福」，配上下卷轴杆与红穗。 */
function HangingCouplet({ size }: ArtProps) {
  const chars = ["迎", "春", "接", "福"] as const;
  return (
    <Svg w={32} h={112} size={size}>
      <g className={styles.swing}>
        <path d="M16 2 L9 10 M16 2 L23 10" stroke={GOLD_DEEP} strokeWidth="1.1" fill="none" />
        <circle cx="16" cy="2.5" r="1.6" fill={GOLD} />
        {/* 上卷轴杆 */}
        <rect x="2" y="9.5" width="28" height="3.2" rx="1.4" fill={GOLD_DEEP} />
        <rect x="5" y="10.2" width="22" height="1.8" rx="0.6" fill={GOLD} />
        {/* 红底金边竖幅 */}
        <rect x="5.5" y="12.7" width="21" height="72" fill={RED} stroke={GOLD} strokeWidth="1" />
        <rect
          x="7.5"
          y="15"
          width="17"
          height="67.4"
          fill="none"
          stroke={GOLD_DEEP}
          strokeWidth="0.55"
          opacity="0.85"
        />
        {chars.map((char, index) => (
          <text
            key={char}
            x="16"
            y={25 + index * 16}
            textAnchor="middle"
            dominantBaseline="central"
            fontSize="11.5"
            fontWeight="700"
            fill={GOLD_LIGHT}
            fontFamily={SERIF}
          >
            {char}
          </text>
        ))}
        {/* 下卷轴杆与流苏 */}
        <rect x="2" y="84.7" width="28" height="3.4" rx="1.4" fill={GOLD_DEEP} />
        <rect x="5" y="85.4" width="22" height="1.9" rx="0.6" fill={GOLD} />
        <circle cx="16" cy="90.5" r="2" fill={GOLD} />
        <path d="M13.5 92.8 H18.5 L20 109 H12 Z" fill={RED} />
        <path
          d="M14.8 94 L14 108 M16 94 V108 M17.2 94 L18 108"
          stroke={RED_DEEP}
          strokeWidth="0.6"
          fill="none"
        />
      </g>
    </Svg>
  );
}

/** 元宝内部图形(40×26)，供独立图标与右下聚宝角景复用。 */
function IngotShape() {
  return (
    <>
      <path
        d="M3 6 C3 12 6 20 12 23 H28 C34 20 37 12 37 6 C32 10 26 11 20 11 C14 11 8 10 3 6 Z"
        fill={GOLD}
      />
      <path
        d="M7 15 C9 20 11 22 14 23 H26 C29 22 31 20 33 15 C28 17 24 18 20 18 C16 18 12 17 7 15 Z"
        fill={GOLD_DEEP}
        opacity="0.55"
      />
      <path
        d="M1.5 2.5 C1.5 7 4 9 6 9.5 C6 6 5 3.5 1.5 2.5 Z M38.5 2.5 C38.5 7 36 9 34 9.5 C34 6 35 3.5 38.5 2.5 Z"
        fill={GOLD_LIGHT}
        stroke={GOLD_DEEP}
        strokeWidth="0.6"
      />
      <ellipse
        cx="20"
        cy="9"
        rx="16"
        ry="5.2"
        fill={GOLD_LIGHT}
        stroke={GOLD_DEEP}
        strokeWidth="0.6"
      />
      <ellipse cx="20" cy="9.5" rx="11" ry="3" fill={GOLD} />
      <path
        d="M12 9 Q20 11.5 28 9"
        fill="none"
        stroke={GOLD_LIGHT}
        strokeWidth="0.9"
        strokeLinecap="round"
      />
    </>
  );
}

/** 锦鲤内部图形(52×28)。 */
function KoiShape() {
  return (
    <>
      <g className={styles.wag}>
        <path
          d="M14 14 C9 9 5 5 1.5 3 C3.5 9 3.5 13 3 14 C3.5 15 3.5 19 1.5 25 C5 23 9 19 14 14 Z"
          fill={GOLD}
          stroke={GOLD_DEEP}
          strokeWidth="0.5"
        />
      </g>
      <path
        d="M49 14 C46 7 36 5.5 26 8.5 C19 10.5 15 13 12 14 C15 15 19 17.5 26 19.5 C36 22.5 46 21 49 14 Z"
        fill={RED}
      />
      <path
        d="M16 15.2 C24 19 38 21 49 14.4 C40 18.5 26 18 16 15.2 Z"
        fill={RED_LIGHT}
        opacity="0.55"
      />
      <ellipse
        cx="30"
        cy="11.5"
        rx="6"
        ry="2.8"
        transform="rotate(-8 30 11.5)"
        fill={CREAM}
        opacity="0.92"
      />
      <ellipse cx="40" cy="17" rx="3.2" ry="1.6" fill={CREAM} opacity="0.85" />
      <path
        d="M26 8.6 C29 3 36 2.5 39 6.2 C35 6 31 7 29.5 9.2 Z"
        fill={GOLD}
        stroke={GOLD_DEEP}
        strokeWidth="0.4"
      />
      <path
        d="M34 19.5 C33 24.5 28 26.5 25 25.5 C28 23.5 29.5 21.5 29.8 19.8 Z"
        fill={GOLD}
        stroke={GOLD_DEEP}
        strokeWidth="0.4"
      />
      <circle cx="43.5" cy="12" r="1.9" fill={CREAM} />
      <circle cx="43.9" cy="12.1" r="1" fill={INK} />
      <path
        d="M49 14 q2.5 0.4 3 3 M49 14 q2.2 -0.8 2.6 -3"
        fill="none"
        stroke={GOLD_DEEP}
        strokeWidth="0.8"
        strokeLinecap="round"
      />
    </>
  );
}

/** 右下角景(红火迎春):祥云承托端正倒福与一束闪烁引线的小炮仗。 */
function VignetteRed({ size }: ArtProps) {
  return (
    <Svg w={122} h={74} size={size}>
      <AuspiciousClouds x={4} y={48} />
      {/* 左侧端正菱形倒福 */}
      <g transform="translate(16 14) scale(1.22)">
        <FuShape />
      </g>
      {/* 右侧一束红金炮仗 */}
      <g transform="translate(72 16) rotate(6 16 24)">
        {[3, 12.5, 22].map((x, index) => (
          <g key={x}>
            <rect x={x} y="11" width="7" height="26" rx="1" fill={RED} />
            <rect x={x + 1} y="12" width="1.7" height="24" fill={RED_LIGHT} opacity="0.5" />
            <rect x={x} y="11" width="7" height="3" fill={GOLD} />
            <rect x={x} y="34" width="7" height="3" fill={GOLD} />
            <path
              d={`M${x + 3.5} 11 Q${x + 3} ${7 - index} ${x + 5.5} ${5 - index}`}
              fill="none"
              stroke={GOLD_DEEP}
              strokeWidth="0.9"
              strokeLinecap="round"
            />
          </g>
        ))}
        <rect x="2" y="22" width="28" height="3" rx="1" fill={GOLD_DEEP} />
        <polygon
          className={styles.spark}
          points="18,0.5 19.1,3.6 22.3,4.2 19.5,5.9 20.3,9 18,7 15.7,9 16.5,5.9 13.7,4.2 16.9,3.6"
          fill={GOLD_LIGHT}
        />
      </g>
    </Svg>
  );
}

/** 右下角景(招财进宝):祥云托举聚宝福袋、大金元宝与铜钱叠堆。 */
function VignetteFortune({ size }: ArtProps) {
  return (
    <Svg w={126} h={74} size={size}>
      <AuspiciousClouds x={5} y={48} />
      {/* 左侧金元宝 */}
      <g transform="translate(12 31) scale(1.05)">
        <IngotShape />
      </g>
      {/* 中间「财」字红金福袋 */}
      <g transform="translate(52 14) scale(1.22)">
        <path
          d="M15 9 C6 11 2 20 3 27 C4 32 9 34 15 34 C21 34 26 32 27 27 C28 20 24 11 15 9 Z"
          fill={RED}
        />
        <path
          d="M15 9 C9 12 7 21 8 31 C6 29 5 24 6 20 C7 15 10 11 15 9 Z"
          fill={RED_LIGHT}
          opacity="0.45"
        />
        <path d="M10 4.5 L20 4.5 L19 9.5 L11 9.5 Z" fill={RED_DEEP} />
        <path
          d="M8.5 5 Q11.5 0.5 15 3.2 Q18.5 0.5 21.5 5"
          fill={RED}
          stroke={RED_DEEP}
          strokeWidth="0.6"
        />
        <rect x="9" y="8" width="12" height="2.4" rx="1.2" fill={GOLD} />
        <text
          x="15"
          y="23"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="12"
          fontWeight="700"
          fill={GOLD}
          fontFamily={SERIF}
        >
          财
        </text>
      </g>
      {/* 右侧铜钱 */}
      <g transform="translate(103 44)">
        <CoinShape r={9.5} />
      </g>
      <g transform="translate(91 53)">
        <CoinShape r={7.2} />
      </g>
    </Svg>
  );
}

/** 右下角景(年年有余):淡金水波祥云间一对戏水锦鲤。 */
function VignetteKoi({ size }: ArtProps) {
  return (
    <Svg w={136} h={74} size={size}>
      {/* 水波涟漪 */}
      <g fill="none" strokeLinecap="round" opacity="0.58">
        <ellipse cx="68" cy="54" rx="54" ry="12" stroke={GOLD} strokeWidth="1.2" />
        <ellipse cx="68" cy="54" rx="34" ry="7" stroke={GOLD_DEEP} strokeWidth="0.9" />
      </g>
      <AuspiciousClouds x={10} y={48} />
      {/* 上方主锦鲤 */}
      <g transform="translate(36 8) rotate(-8 26 14) scale(1.25)">
        <KoiShape />
      </g>
      {/* 下方伴游小锦鲤(镜像游向) */}
      <g transform="translate(88 33) scale(-0.9 0.9) rotate(-6 26 14)">
        <KoiShape />
      </g>
    </Svg>
  );
}

/** 右下角景(丁未羊年):祥云、红梅枝头与眨眼的奶白瑞羊。 */
function VignetteGoat({ size }: ArtProps) {
  const horn = (
    <path
      d="M14 14 C5 9 -1 17 4 23 C7 26 11 23 9.5 20"
      fill="none"
      stroke={GOLD_DEEP}
      strokeWidth="3.2"
      strokeLinecap="round"
    />
  );
  const ear = (
    <g transform="rotate(-18 7 27)">
      <ellipse
        cx="7"
        cy="27"
        rx="5.6"
        ry="2.8"
        fill={CREAM}
        stroke={CREAM_EDGE}
        strokeWidth="0.7"
      />
      <ellipse cx="7.4" cy="27" rx="3.3" ry="1.4" fill="#f08a8a" />
    </g>
  );
  const mirror = "matrix(-1 0 0 1 44 0)";

  const plum = (cx: number, cy: number, r: number) => (
    <g transform={`translate(${cx} ${cy})`}>
      {[0, 72, 144, 216, 288].map((deg) => (
        <circle
          key={deg}
          cx={Math.cos((deg * Math.PI) / 180) * r}
          cy={Math.sin((deg * Math.PI) / 180) * r}
          r={r * 0.85}
          fill={RED_LIGHT}
        />
      ))}
      <circle cx="0" cy="0" r={r * 0.55} fill={GOLD_LIGHT} />
    </g>
  );

  return (
    <Svg w={124} h={80} size={size}>
      <AuspiciousClouds x={4} y={53} />
      {/* 左侧梅花小缀 */}
      <path
        d="M8 62 Q22 46 38 38"
        fill="none"
        stroke={INK}
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity="0.55"
      />
      {plum(22, 46, 3.3)}
      {plum(34, 38, 2.7)}
      {plum(15, 55, 2.3)}

      {/* 右侧瑞羊 */}
      <g transform="translate(54 10) scale(1.26)">
        {horn}
        <g transform={mirror}>{horn}</g>
        {ear}
        <g transform={mirror}>{ear}</g>
        <ellipse
          cx="22"
          cy="26"
          rx="13"
          ry="13.5"
          fill={CREAM}
          stroke={CREAM_EDGE}
          strokeWidth="0.8"
        />
        <path d="M17 14 Q22 9 27 14 Q22 12.2 17 14 Z" fill="#f2dcae" />
        <circle cx="12" cy="30.5" r="2.6" fill={RED} opacity="0.28" />
        <circle cx="32" cy="30.5" r="2.6" fill={RED} opacity="0.28" />
        <g className={styles.blink}>
          <ellipse cx="16.5" cy="24.5" rx="1.7" ry="2.1" fill={INK} />
          <ellipse cx="27.5" cy="24.5" rx="1.7" ry="2.1" fill={INK} />
          <circle cx="17.1" cy="23.8" r="0.6" fill="#ffffff" />
          <circle cx="28.1" cy="23.8" r="0.6" fill="#ffffff" />
        </g>
        <ellipse cx="22" cy="32.5" rx="6.8" ry="5" fill="#f8e4bd" />
        <ellipse cx="20" cy="31.5" rx="0.9" ry="1.2" fill="#8a4a3a" />
        <ellipse cx="24" cy="31.5" rx="0.9" ry="1.2" fill="#8a4a3a" />
        <path
          d="M19.6 34.6 Q22 37 24.4 34.6"
          fill="none"
          stroke="#8a4a3a"
          strokeWidth="0.9"
          strokeLinecap="round"
        />
        <path d="M10.5 37.5 Q22 41.5 33.5 37.5 L32.8 41.5 Q22 46.5 11.2 41.5 Z" fill={RED} />
        <circle cx="16" cy="42" r="0.9" fill={GOLD} />
        <circle cx="22" cy="43.6" r="0.9" fill={GOLD} />
        <circle cx="28" cy="42" r="0.9" fill={GOLD} />
        <path d="M19.5 40 Q22 46 24.5 40 Z" fill={CREAM} stroke={CREAM_EDGE} strokeWidth="0.6" />
      </g>
    </Svg>
  );
}

/** 侧栏底角单枚吉物:端正菱形倒福。 */
function Fu({ size }: ArtProps) {
  return (
    <Svg w={32} h={32} size={size}>
      <FuShape />
    </Svg>
  );
}

/** 侧栏底角单枚吉物:元宝。 */
function Ingot({ size }: ArtProps) {
  return (
    <Svg w={40} h={26} size={size}>
      <IngotShape />
    </Svg>
  );
}

/** 侧栏底角单枚吉物:一碗热腾腾的饺子(年夜饭)。 */
function Dumplings({ size }: ArtProps) {
  const dumpling = (x: number, y: number, turn: number) => (
    <g transform={`translate(${x} ${y}) rotate(${turn} 8 4)`}>
      <path
        d="M0 6 C0 -3 16 -3 16 6 C12 8.5 4 8.5 0 6 Z"
        fill={CREAM}
        stroke={CREAM_EDGE}
        strokeWidth="0.7"
      />
      <path
        d="M4 0.8 L4.6 4.6 M8 0 V4.6 M12 0.8 L11.4 4.6"
        stroke={CREAM_EDGE}
        strokeWidth="0.7"
        strokeLinecap="round"
      />
    </g>
  );
  return (
    <Svg w={46} h={34} size={size}>
      <path
        className={styles.steam}
        d="M16 11 C13 8 19 6 16 3"
        fill="none"
        stroke={CREAM}
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path
        className={`${styles.steam} ${styles.steamLate}`}
        d="M29 11 C26 8 32 6 29 3"
        fill="none"
        stroke={CREAM}
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <path d="M3 16 H43 C43 26 35 32 23 32 C11 32 3 26 3 16 Z" fill={RED} />
      <path d="M4.2 21.5 C10 24.5 36 24.5 41.8 21.5" fill="none" stroke={GOLD} strokeWidth="1.6" />
      <rect x="17" y="31" width="12" height="2.4" rx="1" fill={GOLD_DEEP} />
      <ellipse cx="23" cy="16" rx="20" ry="3.4" fill={GOLD} stroke={GOLD_DEEP} strokeWidth="0.5" />
      <ellipse cx="23" cy="16.4" rx="18" ry="2.5" fill={RED_DEEP} />
      {dumpling(5, 11, -8)}
      {dumpling(16, 8.5, 4)}
      {dumpling(25.5, 11.5, 10)}
    </Svg>
  );
}

/** 侧栏底角单枚吉物:精致中国结。 */
function ChineseKnot({ size }: ArtProps) {
  return (
    <Svg w={28} h={48} size={size}>
      <g className={styles.swing}>
        <line x1="14" y1="0" x2="14" y2="5" stroke={RED_DEEP} strokeWidth="1.4" />
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 6 L23 15.5 L14 25 L5 15.5 Z" stroke={RED} strokeWidth="3" />
          <circle cx="3.6" cy="15.5" r="2.8" stroke={RED} strokeWidth="2.1" />
          <circle cx="24.4" cy="15.5" r="2.8" stroke={RED} strokeWidth="2.1" />
          <circle cx="14" cy="27" r="2.6" stroke={RED} strokeWidth="2.1" />
          <path d="M14 10.5 L18.5 15.5 L14 20.5 L9.5 15.5 Z" stroke={RED_DEEP} strokeWidth="1.6" />
        </g>
        <circle cx="14" cy="15.5" r="2" fill={GOLD} />
        <circle cx="14" cy="31.2" r="2.2" fill={GOLD} />
        <rect x="12.6" y="33" width="2.8" height="3" fill={GOLD_DEEP} />
        <path d="M11.5 36 H16.5 L18.5 47 H9.5 Z" fill={RED} />
        <path
          d="M12.5 37 L11.5 47 M14 37 V47 M15.5 37 L16.5 47"
          stroke={RED_DEEP}
          strokeWidth="0.6"
          fill="none"
        />
      </g>
    </Svg>
  );
}

export const NEW_YEAR_ART: Readonly<Record<string, ArtEntry>> = {
  "hanging-lantern": { Component: HangingLantern, size: 92 },
  "hanging-palace-lantern": { Component: HangingPalaceLantern, size: 96 },
  "hanging-fortune": { Component: HangingFortune, size: 92 },
  "hanging-couplet": { Component: HangingCouplet, size: 106 },
  "ny-vignette-red": { Component: VignetteRed, size: 72 },
  "ny-vignette-fortune": { Component: VignetteFortune, size: 72 },
  "ny-vignette-koi": { Component: VignetteKoi, size: 70 },
  "ny-vignette-goat": { Component: VignetteGoat, size: 76 },
  fu: { Component: Fu, size: 22 },
  ingot: { Component: Ingot, size: 20 },
  dumplings: { Component: Dumplings, size: 24 },
  "chinese-knot": { Component: ChineseKnot, size: 28 },
};
