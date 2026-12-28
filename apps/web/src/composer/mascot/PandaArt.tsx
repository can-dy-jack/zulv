import { useId } from "react";
import type { PandaPose } from "./pandaModel.ts";
import styles from "./PandaMascot.module.css";

interface PandaArtProps {
  readonly pose: PandaPose;
  /** 是否处于悬停(用于轻晃耳朵)。 */
  readonly hovered: boolean;
  /** 爬行时朝左。 */
  readonly facingLeft?: boolean;
}

// 熊猫本身的固有毛色(黑白)与少量点缀(脸颊腮红、翠竹、爪垫);
// 主题相关道具(降落伞、感叹号、微光)全部走语义 token,保证深浅主题和谐。
const FUR_WHITE = "#ffffff";
const FUR_SHADE = "#eaedf3";
const FUR_INK = "#181a22";
const EYE_IRIS = "#35303e";
const BLUSH = "#ff94ad";
const PAW_PAD = "#e8bfc9";
const BAMBOO = "#4eb867";
const BAMBOO_DARK = "#318546";
const BAMBOO_LIGHT = "#8ce09b";
const SWEAT = "#63b3ff";

/** 熊猫主体轮廓路径:复刻 zulv 标志性的圆润蓬松脸颊、低宽鼻头与圆耳朵比例。 */
const HEAD_PATH =
  "M48 45 C61.5 45 71 53 71 64.5 C72.6 71.5 69.5 79.8 62.2 82.4 C57.2 84.1 52.4 84.4 48 84.4 C43.6 84.4 38.8 84.1 33.8 82.4 C26.5 79.8 23.4 71.5 25 64.5 C25 53 34.5 45 48 45 Z";
const EYE_PATCH_PATH =
  "M0 -7.2 C4.1 -7.2 5.2 -3.1 4.6 1 C3.9 5.2 2 7.8 0 7.8 C-2 7.8 -4.2 5.2 -4.6 1 C-5.2 -3.1 -4.1 -7.2 0 -7.2 Z";

/**
 * 分层矢量熊猫 SVG。
 * 瞳孔偏移通过父元素上的 `--eye-x` / `--eye-y` CSS 变量驱动(零 React 重渲染),
 * 表情、四肢与道具随 `pose` 切换。
 */
export function PandaArt({ pose, hovered, facingLeft = false }: PandaArtProps) {
  const uid = useId();
  const outlineMaskId = `${uid}-head`;
  const happyEyes =
    pose === "poke" || pose === "celebrate" || pose === "wave" || pose === "shy" || pose === "land";
  const sleeping = pose === "sleep";
  const dizzy = pose === "dizzy";
  const worried = pose === "error";
  const surprised = pose === "grabbed";
  const showBlush =
    pose === "poke" ||
    pose === "shy" ||
    pose === "celebrate" ||
    pose === "munch" ||
    pose === "wave";
  const showBamboo = pose === "munch";
  const showGlasses = pose === "working";
  const showParachute = pose === "parachute";
  const showCopter = pose === "copter";
  const showLegsAir =
    pose === "grabbed" || pose === "dizzy" || pose === "parachute" || pose === "copter";
  const showWaveArm =
    pose === "wave" || pose === "celebrate" || pose === "waiting" || pose === "poke";
  const showThinkingArm = pose === "thinking";
  const showTypingArms = pose === "working";
  const showGrabbedArms = pose === "grabbed" || pose === "dizzy";
  const showParachuteArms = pose === "parachute";
  const hugging = pose === "hug";
  const showDefaultPaws =
    !hugging &&
    !showBamboo &&
    !showWaveArm &&
    !showThinkingArm &&
    !showTypingArms &&
    !showGrabbedArms &&
    !showParachuteArms;

  if (pose === "crawl") {
    return (
      <svg
        className={styles.svg}
        viewBox="0 0 96 108"
        width={68}
        height={76.5}
        data-pose={pose}
        aria-hidden="true"
      >
        <CrawlingPanda facingLeft={facingLeft} />
      </svg>
    );
  }

  return (
    <svg
      className={styles.svg}
      viewBox="0 0 96 108"
      width={68}
      height={76.5}
      data-pose={pose}
      data-hovered={hovered || undefined}
      aria-hidden="true"
    >
      <defs>
        <path id={outlineMaskId} d={HEAD_PATH} />
      </defs>

      {/* ============ 顶部悬浮道具层(降落伞 / 竹蜻蜓 / 气泡符号) ============ */}
      {showParachute && (
        <g className={styles.parachute}>
          {/* 伞绳连接到小熊猫举起的两只爪子 */}
          <g stroke="var(--text-3)" strokeWidth="1.2" strokeLinecap="round" opacity="0.85">
            <line x1="20" y1="26" x2="33" y2="74" />
            <line x1="37" y1="25" x2="35" y2="74" />
            <line x1="59" y1="25" x2="61" y2="74" />
            <line x1="76" y1="26" x2="63" y2="74" />
          </g>
          {/* 降落伞顶蓬:主题强调色 + 奶白条纹 */}
          <path
            d="M16 26 C18 7 32 3 48 3 C64 3 78 7 80 26 C73 22 65 22 59 26 C53 22 43 22 37 26 C31 22 23 22 16 26 Z"
            fill="var(--accent)"
            stroke={FUR_WHITE}
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path
            d="M37 26 C38 11 42 4 48 3 C54 4 58 11 59 26 C53 22 43 22 37 26 Z"
            fill={FUR_WHITE}
            opacity="0.92"
          />
          <circle cx="48" cy="3" r="2.2" fill="var(--accent)" stroke={FUR_WHITE} strokeWidth="1" />
        </g>
      )}

      {showCopter && (
        <g className={styles.copter}>
          {/* 竹蜻蜓立柱 */}
          <rect
            x="46.4"
            y="34"
            width="3.2"
            height="12"
            rx="1.5"
            fill={BAMBOO_DARK}
            stroke={FUR_WHITE}
            strokeWidth="1"
          />
          {/* 旋转残影盘 + 旋转竹叶桨 */}
          <ellipse cx="48" cy="34" rx="22" ry="3.6" fill={BAMBOO_LIGHT} opacity="0.32" />
          <g className={styles.copterRotor}>
            <ellipse
              cx="48"
              cy="34"
              rx="22"
              ry="3.4"
              fill={BAMBOO}
              stroke={FUR_WHITE}
              strokeWidth="1.2"
            />
            <ellipse cx="48" cy="34" rx="14" ry="1.8" fill={BAMBOO_LIGHT} opacity="0.85" />
          </g>
          <circle
            cx="48"
            cy="34"
            r="2.6"
            fill="var(--warning)"
            stroke={FUR_WHITE}
            strokeWidth="1"
          />
          {/* 气流弧线 */}
          <path
            className={styles.copterWind}
            d="M24 38 Q48 42 72 38"
            fill="none"
            stroke="var(--text-3)"
            strokeWidth="1.2"
            strokeLinecap="round"
            strokeDasharray="5 5"
          />
        </g>
      )}

      {pose === "thinking" && (
        <g className={styles.thinkDots}>
          <circle className={styles.dot1} cx="68" cy="36" r="2.4" fill="var(--text-3)" />
          <circle className={styles.dot2} cx="75" cy="30" r="3.1" fill="var(--text-2)" />
          <circle className={styles.dot3} cx="83" cy="24" r="3.8" fill="var(--accent)" />
        </g>
      )}

      {pose === "waiting" && (
        <g className={styles.alertBadge}>
          <circle
            cx="77"
            cy="31"
            r="9.5"
            fill="var(--warning)"
            stroke={FUR_WHITE}
            strokeWidth="2"
          />
          <rect x="75.5" y="25.2" width="3" height="7" rx="1.5" fill={FUR_INK} />
          <circle cx="77" cy="35.3" r="1.6" fill={FUR_INK} />
        </g>
      )}

      {sleeping && (
        <g className={styles.zzz} fill="var(--text-3)">
          <text className={styles.z1} x="68" y="42" fontSize="9" fontWeight="700">
            z
          </text>
          <text className={styles.z2} x="76" y="33" fontSize="11.5" fontWeight="700">
            Z
          </text>
        </g>
      )}

      {(pose === "poke" || pose === "celebrate") && (
        <g className={styles.sparkles}>
          <path
            className={styles.spark1}
            d="M21 39 C21 36.2 24.5 35.4 25.5 38 C26.5 35.4 30 36.2 30 39 C30 42.2 25.5 44.8 25.5 44.8 C25.5 44.8 21 42.2 21 39 Z"
            fill={BLUSH}
          />
          <path
            className={styles.spark2}
            d="M74 30 L75.6 34.4 L80 36 L75.6 37.6 L74 42 L72.4 37.6 L68 36 L72.4 34.4 Z"
            fill="var(--warning)"
          />
          {pose === "celebrate" && (
            <path
              className={styles.spark3}
              d="M17 50 L18.2 53.2 L21.4 54.4 L18.2 55.6 L17 58.8 L15.8 55.6 L12.6 54.4 L15.8 53.2 Z"
              fill="var(--accent)"
            />
          )}
        </g>
      )}

      {/* ============ 熊猫整体(呼吸、偷看、欢呼等躯干动画作用于此层) ============ */}
      <g className={styles.panda}>
        {/* 白色贴纸外描边层:同 favicon.svg,保证深色主题下黑耳朵和黑爪子也清晰立体 */}
        <g fill={FUR_WHITE} stroke={FUR_WHITE} strokeWidth="5.2" strokeLinejoin="round">
          <ellipse cx="48" cy="91.5" rx="16.5" ry="11.5" />
          <circle cx="35.5" cy="99" r="5.6" />
          <circle cx="60.5" cy="99" r="5.6" />
          <g className={styles.headGroup} transform={hugging ? "translate(0 -5)" : undefined}>
            <circle className={styles.earL} cx="31.5" cy="49.5" r="7.8" />
            <circle className={styles.earR} cx="64.5" cy="49.5" r="7.8" />
            <use href={`#${outlineMaskId}`} />
          </g>
        </g>

        {/* --- 身体与腿脚 --- */}
        <g className={styles.torso}>
          {/* 胖乎乎白肚子 */}
          <ellipse
            cx="48"
            cy="91.5"
            rx="16.5"
            ry="11.5"
            fill={FUR_WHITE}
            stroke={FUR_INK}
            strokeWidth="1.9"
          />
          {/* 肚子底部轻阴影 */}
          <path d="M34 95 C38 100.5 58 100.5 62 95 C58 102 38 102 34 95 Z" fill={FUR_SHADE} />
          {/* 熊猫黑色肩带(大熊猫标志性黑肩背) */}
          <path
            d="M33.2 84.8 C38.5 88.2 57.5 88.2 62.8 84.8 C64.2 87.5 64.5 90.2 63.6 92.4 C57.2 89.8 38.8 89.8 32.4 92.4 C31.5 90.2 31.8 87.5 33.2 84.8 Z"
            fill={FUR_INK}
          />

          {/* 悬空蹬腿 / 落地坐腿 */}
          <g className={showLegsAir ? styles.legLKick : undefined}>
            <ellipse
              cx="35.5"
              cy="99"
              rx="6.1"
              ry="5.1"
              transform="rotate(-14 35.5 99)"
              fill={FUR_INK}
            />
            <circle
              cx="35.5"
              cy="99.6"
              r="2.1"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
            <circle
              cx="33.1"
              cy="97.3"
              r="0.9"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
            <circle
              cx="35.6"
              cy="96.6"
              r="0.9"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
            <circle
              cx="37.9"
              cy="97.4"
              r="0.9"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
          </g>
          <g className={showLegsAir ? styles.legRKick : undefined}>
            <ellipse
              cx="60.5"
              cy="99"
              rx="6.1"
              ry="5.1"
              transform="rotate(14 60.5 99)"
              fill={FUR_INK}
            />
            <circle
              cx="60.5"
              cy="99.6"
              r="2.1"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
            <circle
              cx="58.1"
              cy="97.4"
              r="0.9"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
            <circle
              cx="60.4"
              cy="96.6"
              r="0.9"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
            <circle
              cx="62.9"
              cy="97.3"
              r="0.9"
              fill={PAW_PAD}
              opacity={showLegsAir ? 0.95 : 0.72}
            />
          </g>
        </g>

        {/* --- 头部(耳朵、圆脸、眼圈、眼珠、鼻子、嘴、小眼镜) --- */}
        {/* 抱着按钮时整个头往上让,怀里露出按钮 */}
        <g className={styles.headGroup} transform={hugging ? "translate(0 -5)" : undefined}>
          {/* 双耳 */}
          <g className={styles.earL}>
            <circle cx="31.5" cy="49.5" r="7.8" fill={FUR_INK} />
            <circle cx="32.2" cy="50.4" r="3.4" fill="#2d2936" opacity="0.55" />
          </g>
          <g className={styles.earR}>
            <circle cx="64.5" cy="49.5" r="7.8" fill={FUR_INK} />
            <circle cx="63.8" cy="50.4" r="3.4" fill="#2d2936" opacity="0.55" />
          </g>

          {/* 脑袋轮廓与下巴软阴影 */}
          <use href={`#${outlineMaskId}`} fill={FUR_WHITE} stroke={FUR_INK} strokeWidth="2.1" />
          <path d="M29 76.8 C34 83.4 62 83.4 67 76.8 C62.5 82 33.5 82 29 76.8 Z" fill={FUR_SHADE} />

          {/* 标志性斜泪滴黑眼圈 */}
          <g transform="translate(38.2 65.2) rotate(22)">
            <path d={EYE_PATCH_PATH} fill={FUR_INK} />
          </g>
          <g transform="translate(57.8 65.2) rotate(-22)">
            <path d={EYE_PATCH_PATH} fill={FUR_INK} />
          </g>

          {/* 眼睛:不同姿态不同神态 */}
          {happyEyes ? (
            <g
              fill="none"
              stroke={FUR_WHITE}
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M35.6 64.8 Q38.4 61.5 41.2 64.8" />
              <path d="M54.8 64.8 Q57.6 61.5 60.4 64.8" />
            </g>
          ) : sleeping ? (
            <g fill="none" stroke="#e4e7f0" strokeWidth="1.9" strokeLinecap="round">
              <path d="M35.8 65.2 Q38.4 67.6 41 65.2" />
              <path d="M55 65.2 Q57.6 67.6 60.2 65.2" />
            </g>
          ) : dizzy ? (
            <g fill="none" stroke={FUR_WHITE} strokeWidth="1.5" strokeLinecap="round">
              <g className={styles.spiralL}>
                <path d="M38.5 64.2 a1.2 1.2 0 1 1 1.2 1.2 a2.4 2.4 0 1 1 -2.4 -2.4 a3.5 3.5 0 0 1 3.5 2.5" />
              </g>
              <g className={styles.spiralR}>
                <path d="M57.5 64.2 a1.2 1.2 0 1 1 1.2 1.2 a2.4 2.4 0 1 1 -2.4 -2.4 a3.5 3.5 0 0 1 3.5 2.5" />
              </g>
            </g>
          ) : worried ? (
            <g fill="none" stroke={FUR_WHITE} strokeWidth="2" strokeLinecap="round">
              <path d="M36.3 62.6 L40.5 65.2 L36.3 67.4" />
              <path d="M59.7 62.6 L55.5 65.2 L59.7 67.4" />
            </g>
          ) : (
            <g className={styles.eyesBlink}>
              {/* 左眼:跟随鼠标的瞳孔 */}
              <g className={styles.eyeTrack}>
                {surprised ? (
                  <>
                    <circle cx="38.8" cy="64.1" r="3.2" fill={FUR_WHITE} />
                    <circle cx="38.8" cy="64.1" r="1.45" fill={FUR_INK} />
                  </>
                ) : (
                  <>
                    <circle cx="38.8" cy="64.1" r="2.7" fill={EYE_IRIS} />
                    <circle cx="38.1" cy="63.1" r="1.35" fill={FUR_WHITE} />
                    <circle cx="40.0" cy="65.3" r="0.55" fill={FUR_WHITE} opacity="0.7" />
                  </>
                )}
              </g>
              {/* 右眼 */}
              <g className={styles.eyeTrack}>
                {surprised ? (
                  <>
                    <circle cx="57.2" cy="64.1" r="3.2" fill={FUR_WHITE} />
                    <circle cx="57.2" cy="64.1" r="1.45" fill={FUR_INK} />
                  </>
                ) : (
                  <>
                    <circle cx="57.2" cy="64.1" r="2.7" fill={EYE_IRIS} />
                    <circle cx="56.5" cy="63.1" r="1.35" fill={FUR_WHITE} />
                    <circle cx="58.4" cy="65.3" r="0.55" fill={FUR_WHITE} opacity="0.7" />
                  </>
                )}
              </g>
            </g>
          )}

          {/* 工作态小圆框眼镜 */}
          {showGlasses && (
            <g
              className={styles.glasses}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="1.5"
              strokeLinecap="round"
            >
              <circle cx="38.5" cy="64.5" r="6.4" fill="var(--accent-subtle)" />
              <circle cx="57.5" cy="64.5" r="6.4" fill="var(--accent-subtle)" />
              <path d="M44.9 64.5 Q48 63.2 51.1 64.5" />
            </g>
          )}

          {/* 腮红 */}
          <g className={styles.blush} opacity={showBlush ? 0.85 : 0.28}>
            <ellipse cx="30.2" cy="73.2" rx="3.9" ry="2.2" fill={BLUSH} />
            <ellipse cx="65.8" cy="73.2" rx="3.9" ry="2.2" fill={BLUSH} />
          </g>

          {/* 鼻子与高光 */}
          <path
            d="M44.2 72.1 C44.2 70.6 45.9 70 48 70 C50.1 70 51.8 70.6 51.8 72.1 C51.8 74.1 49.8 75.5 48 75.5 C46.2 75.5 44.2 74.1 44.2 72.1 Z"
            fill={FUR_INK}
          />
          <ellipse cx="46.7" cy="71.6" rx="1.25" ry="0.45" fill={FUR_WHITE} opacity="0.45" />

          {/* 嘴巴 */}
          {surprised || pose === "waiting" ? (
            <ellipse cx="48" cy="78.6" rx="2.1" ry="2.2" fill={FUR_INK} />
          ) : dizzy || worried ? (
            <path
              d="M43.6 78.6 Q45.8 77.1 48 78.6 Q50.2 80.1 52.4 78.6"
              fill="none"
              stroke={FUR_INK}
              strokeWidth="1.65"
              strokeLinecap="round"
            />
          ) : sleeping ? (
            <path
              d="M45.6 77.8 Q48 79.4 50.4 77.8"
              fill="none"
              stroke={FUR_INK}
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          ) : pose === "munch" ? (
            <g className={styles.chewMouth}>
              <path
                d="M48 75.3 V76.8 M48 76.8 C47 79.1 44.4 79.4 43.2 77.8 M48 76.8 C49 79.1 51.6 79.4 52.8 77.8"
                fill="none"
                stroke={FUR_INK}
                strokeWidth="1.65"
                strokeLinecap="round"
              />
            </g>
          ) : (
            <g>
              <path
                d="M48 75.3 V76.9 M48 76.9 C47 79.4 44.2 79.7 42.8 77.9 M48 76.9 C49 79.4 51.8 79.7 53.2 77.9"
                fill="none"
                stroke={FUR_INK}
                strokeWidth="1.65"
                strokeLinecap="round"
              />
              {(pose === "poke" || pose === "celebrate") && (
                <path d="M45.8 78.2 Q48 81.4 50.2 78.2 Z" fill={BLUSH} />
              )}
            </g>
          )}

          {/* 出错/紧张时脑门边的小汗滴 */}
          {worried && (
            <path
              className={styles.sweatDrop}
              d="M68.5 55 C68.5 55 71.5 59.2 71.5 61.2 A3 3 0 1 1 65.5 61.2 C65.5 59.2 68.5 55 68.5 55 Z"
              fill={SWEAT}
              stroke={FUR_WHITE}
              strokeWidth="1"
            />
          )}
        </g>

        {/* --- 前臂与爪子(画在身体最前层,自然搭在输入框顶边上或拿竹子/招手;加白色外描边保证深色底清晰) --- */}
        {showDefaultPaws && (
          <g stroke={FUR_WHITE} strokeWidth="2.8" paintOrder="stroke">
            <ellipse
              cx="34"
              cy="91.5"
              rx="6.2"
              ry="4.5"
              transform="rotate(-22 34 91.5)"
              fill={FUR_INK}
            />
            <ellipse
              cx="62"
              cy="91.5"
              rx="6.2"
              ry="4.5"
              transform="rotate(22 62 91.5)"
              fill={FUR_INK}
            />
          </g>
        )}

        {hugging && (
          <g>
            {/* 怀里的"新建对话"按钮(真按钮藏在下面) */}
            <rect
              x="35"
              y="79"
              width="26"
              height="26"
              rx="7"
              fill="var(--bg-overlay)"
              stroke="var(--border-strong)"
              strokeWidth="1.4"
            />
            <g
              fill="none"
              stroke="var(--text-1)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M47 85 H43.5 Q41 85 41 87.5 V97.5 Q41 100 43.5 100 H53.5 Q56 100 56 97.5 V94" />
              <path d="M53.8 83.6 L57.4 87.2 L49.8 94.8 L45.6 95.6 L46.4 91.4 Z" />
            </g>
            {/* 两只前爪扒着两边,两只后爪勾住底下两个角 */}
            <g fill={FUR_INK} stroke={FUR_WHITE} strokeWidth="2.4" paintOrder="stroke">
              <ellipse cx="33.5" cy="87" rx="6.6" ry="4.4" transform="rotate(24 33.5 87)" />
              <ellipse cx="62.5" cy="87" rx="6.6" ry="4.4" transform="rotate(-24 62.5 87)" />
              <ellipse cx="36" cy="104" rx="6.4" ry="4.4" transform="rotate(24 36 104)" />
              <ellipse cx="60" cy="104" rx="6.4" ry="4.4" transform="rotate(-24 60 104)" />
            </g>
          </g>
        )}

        {showBamboo && (
          <g className={styles.bambooGroup}>
            {/* 翠绿小竹段 + 两片嫩竹叶 */}
            <g transform="rotate(-18 52 84)">
              <rect
                x="41"
                y="81"
                width="26"
                height="4.4"
                rx="2"
                fill={BAMBOO}
                stroke={FUR_WHITE}
                strokeWidth="1.4"
                paintOrder="stroke"
              />
              <line x1="50" y1="80.8" x2="50" y2="85.6" stroke={BAMBOO_DARK} strokeWidth="1.2" />
              <line x1="59" y1="80.8" x2="59" y2="85.6" stroke={BAMBOO_DARK} strokeWidth="1.2" />
              <path d="M64 81.4 Q70 75 74 78.2 Q69 82.4 64 82 Z" fill={BAMBOO_LIGHT} />
              <path d="M65 83.2 Q72 82 75 86.2 Q69 86.8 65 84.2 Z" fill={BAMBOO} />
            </g>
            {/* 两只小黑爪捧着竹子 */}
            <g stroke={FUR_WHITE} strokeWidth="2.4" paintOrder="stroke">
              <ellipse
                cx="38"
                cy="88.5"
                rx="5.5"
                ry="4.2"
                transform="rotate(-25 38 88.5)"
                fill={FUR_INK}
              />
              <ellipse
                cx="56.5"
                cy="86.5"
                rx="5.5"
                ry="4.2"
                transform="rotate(20 56.5 86.5)"
                fill={FUR_INK}
              />
            </g>
          </g>
        )}

        {showWaveArm && (
          <g>
            <g className={pose === "celebrate" || pose === "waiting" ? styles.armLWave : undefined}>
              <ellipse
                cx={pose === "celebrate" || pose === "waiting" ? "29" : "34"}
                cy={pose === "celebrate" || pose === "waiting" ? "82" : "91.5"}
                rx="5.8"
                ry="4.4"
                transform={
                  pose === "celebrate" || pose === "waiting"
                    ? "rotate(38 29 82)"
                    : "rotate(-22 34 91.5)"
                }
                fill={FUR_INK}
                stroke={FUR_WHITE}
                strokeWidth="2.8"
                paintOrder="stroke"
              />
            </g>
            <g className={styles.armRWave}>
              <ellipse
                cx="67"
                cy="81.5"
                rx="6"
                ry="4.4"
                transform="rotate(-40 67 81.5)"
                fill={FUR_INK}
                stroke={FUR_WHITE}
                strokeWidth="2.8"
                paintOrder="stroke"
              />
              <circle cx="69" cy="80.2" r="1.4" fill={PAW_PAD} opacity="0.85" />
            </g>
          </g>
        )}

        {showThinkingArm && (
          <g stroke={FUR_WHITE} strokeWidth="2.6" paintOrder="stroke">
            <ellipse cx="34" cy="92" rx="6" ry="4.4" transform="rotate(-20 34 92)" fill={FUR_INK} />
            {/* 右爪托腮 */}
            <ellipse
              cx="56.5"
              cy="83.5"
              rx="5.5"
              ry="4.2"
              transform="rotate(-35 56.5 83.5)"
              fill={FUR_INK}
            />
          </g>
        )}

        {showTypingArms && (
          <g stroke={FUR_WHITE} strokeWidth="2.6" paintOrder="stroke">
            <ellipse
              className={styles.pawTypeL}
              cx="36.5"
              cy="91"
              rx="5.8"
              ry="4.3"
              transform="rotate(-14 36.5 91)"
              fill={FUR_INK}
            />
            <ellipse
              className={styles.pawTypeR}
              cx="59.5"
              cy="91"
              rx="5.8"
              ry="4.3"
              transform="rotate(14 59.5 91)"
              fill={FUR_INK}
            />
          </g>
        )}

        {showGrabbedArms && (
          <g stroke={FUR_WHITE} strokeWidth="2.8" paintOrder="stroke">
            <ellipse
              className={styles.armFlailL}
              cx="29"
              cy="86"
              rx="6.2"
              ry="4.2"
              transform="rotate(32 29 86)"
              fill={FUR_INK}
            />
            <ellipse
              className={styles.armFlailR}
              cx="67"
              cy="86"
              rx="6.2"
              ry="4.2"
              transform="rotate(-32 67 86)"
              fill={FUR_INK}
            />
          </g>
        )}

        {showParachuteArms && (
          <g stroke={FUR_WHITE} strokeWidth="2.6" paintOrder="stroke">
            <ellipse
              cx="32"
              cy="78"
              rx="5.8"
              ry="4.2"
              transform="rotate(52 32 78)"
              fill={FUR_INK}
            />
            <ellipse
              cx="64"
              cy="78"
              rx="5.8"
              ry="4.2"
              transform="rotate(-52 64 78)"
              fill={FUR_INK}
            />
          </g>
        )}
      </g>
    </svg>
  );
}

/** 侧面的四脚爬行姿态(默认头朝右):和坐姿同一套毛色,对角腿交替迈步。 */
function CrawlingPanda({ facingLeft }: { readonly facingLeft: boolean }) {
  const leg = (x: number, className: string | undefined) => (
    <g className={className}>
      <rect x={x} y="89" width="9.5" height="16" rx="4.7" fill={FUR_INK} />
    </g>
  );
  return (
    <g transform={facingLeft ? "translate(96 0) scale(-1 1)" : undefined}>
      <g className={styles.crawlBody}>
        {/* 白色贴纸外描边 */}
        <g fill={FUR_WHITE} stroke={FUR_WHITE} strokeWidth="5.2">
          <ellipse cx="44" cy="87" rx="23" ry="13" />
          <circle cx="21" cy="82" r="4.5" />
        </g>
        {/* 远侧的两条腿 */}
        {leg(32, styles.crawlLegB)}
        {leg(58, styles.crawlLegA)}
        <circle cx="21" cy="82" r="4.5" fill={FUR_WHITE} stroke={FUR_INK} strokeWidth="1.6" />
        <ellipse
          cx="44"
          cy="87"
          rx="23"
          ry="13"
          fill={FUR_WHITE}
          stroke={FUR_INK}
          strokeWidth="1.9"
        />
        {/* 肩背的黑带连到前腿 */}
        <path
          d="M48 74.6 C54 74 61 76.5 64 80 L62 96 C57 99 51 98 50 95 C53 89 52 81 48 74.6 Z"
          fill={FUR_INK}
        />
        {/* 近侧的两条腿 */}
        {leg(24, styles.crawlLegA)}
        {leg(50, styles.crawlLegB)}
      </g>
      <g className={styles.crawlHead}>
        <g fill={FUR_WHITE} stroke={FUR_WHITE} strokeWidth="5.2">
          <circle cx="68" cy="80" r="14.5" />
          <circle cx="61" cy="67" r="6" />
          <circle cx="76" cy="68" r="6" />
        </g>
        <circle cx="61" cy="67" r="6" fill={FUR_INK} />
        <circle cx="76" cy="68" r="6" fill={FUR_INK} />
        <circle cx="68" cy="80" r="14.5" fill={FUR_WHITE} stroke={FUR_INK} strokeWidth="2" />
        <ellipse
          cx="66.5"
          cy="79"
          rx="3.8"
          ry="5.2"
          transform="rotate(30 66.5 79)"
          fill={FUR_INK}
        />
        <ellipse
          cx="77"
          cy="78.5"
          rx="3.3"
          ry="4.8"
          transform="rotate(-28 77 78.5)"
          fill={FUR_INK}
        />
        <circle cx="67.4" cy="78" r="1.7" fill={FUR_WHITE} />
        <circle cx="76.6" cy="77.6" r="1.6" fill={FUR_WHITE} />
        <ellipse cx="73.5" cy="85" rx="3" ry="2.2" fill={FUR_INK} />
        <path
          d="M73.5 87 Q71.8 90 69.6 88.4 M73.5 87 Q75.2 90 77.4 88.4"
          fill="none"
          stroke={FUR_INK}
          strokeWidth="1.4"
          strokeLinecap="round"
        />
        <ellipse cx="62" cy="86.5" rx="3" ry="1.8" fill={BLUSH} opacity="0.5" />
      </g>
    </g>
  );
}
