import type { CSSProperties, ReactNode } from "react";
import type { ArtEntry } from "./art.tsx";
import styles from "./artNewYear.module.css";
import { useCellCount } from "./useCellCount.ts";

/**
 * 春节摆件。颜色是固定的大红和金,不取主题 token:春节讲究大红大金,强调色换成别的颜色就不吉利了。
 * 深浅主题上都看得清(红、金本身够亮,浅色底上没有再加描边)。
 */
const RED = "#d7191f";
const RED_DEEP = "#a50f16";
const RED_LIGHT = "#ee3b3b";
const GOLD = "#f8c53a";
const GOLD_DEEP = "#c98a12";
const GOLD_LIGHT = "#ffe38f";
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

const delay = (index: number): CSSProperties => ({ animationDelay: `${-((index * 0.83) % 3.2)}s` });

/** 窗口顶边的横向重复:每格一小段绳子 + 一件挂饰,格数跟着容器宽度走。 */
function HangingRow({
  size,
  w,
  h,
  cell,
}: {
  readonly size: number;
  readonly w: number;
  readonly h: number;
  readonly cell: (index: number) => ReactNode;
}) {
  const cellWidth = (size * w) / h;
  const [root, count] = useCellCount(cellWidth);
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
          {cell(index)}
        </svg>
      ))}
    </div>
  );
}

const Rope = ({ w }: { readonly w: number }) => (
  <path
    d={`M0 1.5 Q${w / 2} 7.5 ${w} 1.5`}
    fill="none"
    stroke={GOLD_DEEP}
    strokeWidth="1.2"
    strokeLinecap="round"
  />
);

/** 摇摆的挂件:外层 g 负责定位(transform 属性),内层 g 负责摆动(CSS 动画),两者不能写在同一个元素上。 */
const Swing = ({
  x,
  y,
  scale = 1,
  index,
  children,
}: {
  readonly x: number;
  readonly y: number;
  readonly scale?: number;
  readonly index: number;
  readonly children: ReactNode;
}) => (
  <g transform={`translate(${x} ${y}) scale(${scale})`}>
    <g className={styles.swing} style={delay(index)}>
      {children}
    </g>
  </g>
);

/** 红灯笼,28×52,顶端中心是挂点。 */
function LanternShape() {
  return (
    <>
      <line x1="14" y1="0" x2="14" y2="3" stroke={GOLD_DEEP} strokeWidth="1.2" />
      <rect x="9" y="2.5" width="10" height="3.6" rx="1" fill={GOLD} />
      <ellipse cx="14" cy="22" rx="13" ry="15" fill={RED} />
      <path d="M14 7 C8 11 8 33 14 37 C20 33 20 11 14 7 Z" fill={RED_LIGHT} opacity="0.55" />
      <path
        d="M14 7 C4 12 4 32 14 37 M14 7 C24 12 24 32 14 37 M14 7 V37"
        fill="none"
        stroke={RED_DEEP}
        strokeWidth="0.9"
      />
      <rect x="9" y="36" width="10" height="3.6" rx="1" fill={GOLD} />
      <path d="M14 39.6 V42.5" stroke={GOLD_DEEP} strokeWidth="1.1" />
      <path d="M10.5 42.5 H17.5 L19 51.5 H9 Z" fill={RED} />
      <path
        d="M12 43.5 L11 51 M14 43.5 V51 M16 43.5 L17 51"
        stroke={RED_DEEP}
        strokeWidth="0.6"
        fill="none"
      />
      <rect x="10" y="42" width="8" height="1.8" rx="0.6" fill={GOLD} />
    </>
  );
}

/** 宫灯(六角宫廷灯),32×56:金色灯顶、红色灯身配金色边框和菱形花饰。 */
function PalaceLanternShape() {
  return (
    <>
      <line x1="16" y1="0" x2="16" y2="4" stroke={GOLD_DEEP} strokeWidth="1.2" />
      <path d="M16 3 L27.5 10.5 H4.5 Z" fill={GOLD} />
      <path d="M16 3 L22 10.5 H10 Z" fill={GOLD_LIGHT} opacity="0.6" />
      <rect x="5" y="10.5" width="22" height="2.2" rx="0.6" fill={GOLD_DEEP} />
      <path d="M6.5 12.7 H25.5 L24 35 H8 Z" fill={RED} />
      <path
        d="M6.5 12.7 H10.6 L10 35 H8 Z M25.5 12.7 H21.4 L22 35 H24 Z"
        fill={RED_DEEP}
        opacity="0.55"
      />
      <path d="M10.6 12.7 L10 35 M21.4 12.7 L22 35" stroke={GOLD} strokeWidth="1" fill="none" />
      <path d="M16 17 L19.2 23.5 L16 30 L12.8 23.5 Z" fill={GOLD} />
      <rect x="5" y="35" width="22" height="2.2" rx="0.6" fill={GOLD_DEEP} />
      <path d="M8 37.2 H24 L21.5 41 H10.5 Z" fill={GOLD} />
      <path d="M16 41 V44" stroke={GOLD_DEEP} strokeWidth="1.1" />
      <circle cx="16" cy="45.2" r="1.8" fill={GOLD} />
      <path
        d="M16 47 L12.5 55 M16 47 V55 M16 47 L19.5 55"
        stroke={RED}
        strokeWidth="1.4"
        strokeLinecap="round"
        fill="none"
      />
    </>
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
        opacity="0.8"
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

/** 窗口顶边:一串红灯笼,大小两种交替。 */
function LanternString({ size }: ArtProps) {
  return (
    <HangingRow
      size={size}
      w={120}
      h={58}
      cell={(index) => (
        <>
          <Rope w={120} />
          {index % 2 === 0 ? (
            <Swing x={46} y={4.5} index={index}>
              <LanternShape />
            </Swing>
          ) : (
            <Swing x={49.5} y={4.5} scale={0.75} index={index}>
              <LanternShape />
            </Swing>
          )}
        </>
      )}
    />
  );
}

/** 窗口顶边:一串宫灯。 */
function PalaceLanternString({ size }: ArtProps) {
  return (
    <HangingRow
      size={size}
      w={128}
      h={62}
      cell={(index) => (
        <>
          <Rope w={128} />
          <Swing x={48} y={4.5} index={index}>
            <PalaceLanternShape />
          </Swing>
        </>
      )}
    />
  );
}

/** 窗口顶边:一串流苏吊坠(铜钱 + 红流苏)。 */
function PendantString({ size }: ArtProps) {
  return (
    <HangingRow
      size={size}
      w={104}
      h={58}
      cell={(index) => (
        <>
          <Rope w={104} />
          <Swing x={52} y={4.5} index={index}>
            <line x1="0" y1="0" x2="0" y2="9" stroke={GOLD_DEEP} strokeWidth="1" />
            <circle cx="0" cy="9" r="1.7" fill={RED} />
            <g transform="translate(0 18)">
              <CoinShape r={8} />
            </g>
            <path d="M0 26 V29" stroke={RED_DEEP} strokeWidth="1.2" />
            <polygon
              points="0,28.5 2.8,31.5 0,34.5 -2.8,31.5"
              fill={RED}
              stroke={GOLD}
              strokeWidth="0.6"
            />
            <path d="M-3 34.5 H3 L4.6 51 H-4.6 Z" fill={RED} />
            <path
              d="M-1.8 36 L-2.6 50 M0 36 V50 M1.8 36 L2.6 50"
              stroke={RED_DEEP}
              strokeWidth="0.6"
              fill="none"
            />
          </Swing>
        </>
      )}
    />
  );
}

/** 中国结:红绳盘出的菱形结,下面挂金珠和红流苏。 */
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

/** 倒福:菱形红底金字。 */
function Fu({ size }: ArtProps) {
  return (
    <Svg w={32} h={32} size={size}>
      <FuShape />
    </Svg>
  );
}

/** 三个捆在一起的炮仗,中间的引线上有火星在闪。 */
function Firecrackers({ size }: ArtProps) {
  return (
    <Svg w={32} h={42} size={size}>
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
    </Svg>
  );
}

/** 春联 + 横批的福字:两条红底金字的对联夹着一个倒福。 */
function Couplet({ size }: ArtProps) {
  const strip = (x: number, chars: readonly string[]) => (
    <>
      <rect
        x={x}
        y="1"
        width="15"
        height="40"
        rx="1.5"
        fill={RED}
        stroke={GOLD}
        strokeWidth="0.9"
      />
      {chars.map((char, index) => (
        <text
          key={char}
          x={x + 7.5}
          y={12 + index * 15}
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="10.5"
          fontWeight="700"
          fill={GOLD}
          fontFamily={SERIF}
        >
          {char}
        </text>
      ))}
    </>
  );
  return (
    <Svg w={58} h={42} size={size}>
      {strip(1, ["迎", "春"])}
      {strip(42, ["接", "福"])}
      <g transform="translate(18 8) scale(0.72)">
        <FuShape />
      </g>
      <path d="M29 33 V39" stroke={GOLD_DEEP} strokeWidth="1" />
      <path d="M26.5 38 H31.5 L32 42 H26 Z" fill={RED} />
    </Svg>
  );
}

/** 元宝:两头翘起的金锭,上面一个凹面。 */
function Ingot({ size }: ArtProps) {
  return (
    <Svg w={40} h={26} size={size}>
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
    </Svg>
  );
}

/** 一摞金币加一枚立着的铜钱。 */
function Coins({ size }: ArtProps) {
  return (
    <Svg w={40} h={30} size={size}>
      {[22, 15, 8].map((y) => (
        <g key={y}>
          <path d={`M6 ${y} v6 a12 3.5 0 0 0 24 0 v-6 Z`} fill={GOLD_DEEP} />
          <ellipse cx="18" cy={y} rx="12" ry="3.5" fill={GOLD} />
          <ellipse
            cx="18"
            cy={y}
            rx="8.5"
            ry="2.3"
            fill="none"
            stroke={GOLD_DEEP}
            strokeWidth="0.7"
          />
        </g>
      ))}
      <g transform="translate(31 21)">
        <CoinShape r={7} />
      </g>
    </Svg>
  );
}

/** 福袋(钱袋):红底、金色束口、"财"字。 */
function MoneyBag({ size }: ArtProps) {
  return (
    <Svg w={30} h={36} size={size}>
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
      <path
        d="M15 10 Q12 13 10 12.5 M15 10 Q18 13 20 12.5"
        fill="none"
        stroke={GOLD_DEEP}
        strokeWidth="1"
        strokeLinecap="round"
      />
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
    </Svg>
  );
}

/** 锦鲤(年年有余):红身金鳍,尾巴轻轻摆。 */
function Koi({ size }: ArtProps) {
  return (
    <Svg w={52} h={28} size={size}>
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
    </Svg>
  );
}

/** 一碗热腾腾的饺子(年夜饭)。 */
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

/** 羊(丁未羊年):金色卷角、红围巾、会眨眼的奶白小羊。 */
function Goat({ size }: ArtProps) {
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
  return (
    <Svg w={44} h={47} size={size}>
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
    </Svg>
  );
}

export const NEW_YEAR_ART: Readonly<Record<string, ArtEntry>> = {
  "lantern-string": { Component: LanternString, size: 36 },
  "palace-lantern-string": { Component: PalaceLanternString, size: 38 },
  "pendant-string": { Component: PendantString, size: 36 },
  "chinese-knot": { Component: ChineseKnot, size: 36 },
  fu: { Component: Fu, size: 24 },
  firecrackers: { Component: Firecrackers, size: 34 },
  couplet: { Component: Couplet, size: 36 },
  ingot: { Component: Ingot, size: 26 },
  coins: { Component: Coins, size: 28 },
  "money-bag": { Component: MoneyBag, size: 34 },
  koi: { Component: Koi, size: 24 },
  dumplings: { Component: Dumplings, size: 30 },
  goat: { Component: Goat, size: 38 },
};
