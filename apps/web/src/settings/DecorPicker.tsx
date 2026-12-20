import { Check } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { useTheme } from "../theme/index.ts";
import { ART } from "../theme/decor/art.tsx";
import { decorController, useDecorSelection } from "../theme/decor/controller.ts";
import { particleSwatch } from "../theme/decor/particles.ts";
import { DECOR_PRESETS, NO_DECOR } from "../theme/decor/presets.ts";
import styles from "./DecorPicker.module.css";

/** 固定摆放的预览雪点(百分比坐标 + 半径),只是示意,不做动画。 */
const PREVIEW_DOTS = [
  [12, 18, 2],
  [30, 62, 1.5],
  [48, 24, 2.5],
  [66, 70, 1.5],
  [82, 20, 2],
  [92, 54, 1.5],
  [20, 84, 1.5],
] as const;

/** 「设置 → 外观」里的装饰选择器:"无" + 每个预设一张卡片,缩略图用真实的插画和当前主题的颜色。 */
export function DecorPicker() {
  const { t } = useTranslation();
  const current = useDecorSelection();
  const scheme = useTheme().resolved.colorScheme;
  const options = [
    { id: NO_DECOR, decor: undefined, limited: undefined },
    ...DECOR_PRESETS,
  ] as const;

  return (
    <div className={styles.grid} role="radiogroup" aria-label={t("appearance.decor.title")}>
      {options.map(({ id, decor, limited }) => {
        const selected = current === id;
        const particles = decor?.particles;
        const top = decor?.ornaments?.filter((item) => item.slot === "window-top") ?? [];
        const ornaments = decor?.ornaments?.filter((item) => item.slot !== "window-top") ?? [];
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            className={styles.card}
            onClick={() => decorController.setDecor(id)}
          >
            <span className={styles.stage} aria-hidden>
              {particles !== undefined &&
                PREVIEW_DOTS.map(([x, y, r]) => (
                  <span
                    key={`${x}-${y}`}
                    className={styles.dot}
                    style={{
                      left: `${x}%`,
                      top: `${y}%`,
                      width: r * 2,
                      height: r * 2,
                      background: particleSwatch(particles, scheme),
                    }}
                  />
                ))}
              {top.map((item, index) => {
                const art = ART[item.art];
                if (art === undefined) return null;
                return (
                  <span key={index} className={styles.top}>
                    <art.Component size={Math.min(26, item.size ?? art.size)} />
                  </span>
                );
              })}
              {ornaments.map((item, index) => {
                const art = ART[item.art];
                if (art === undefined) return null;
                return (
                  <span
                    key={index}
                    className={styles.ornament}
                    style={item.rotate === undefined ? undefined : { rotate: `${item.rotate}deg` }}
                  >
                    <art.Component size={Math.min(34, item.size ?? art.size)} />
                  </span>
                );
              })}
              {decor === undefined && (
                <span className={styles.none}>{t("appearance.decor.presets.none")}</span>
              )}
            </span>
            <span className={styles.footer}>
              <span className={styles.label}>{t(`appearance.decor.presets.${id}`)}</span>
              {limited !== undefined && (
                <span className={styles.badge}>
                  {t("appearance.decor.limited", { year: limited.year })}
                </span>
              )}
              {selected && (
                <span className={styles.check} aria-hidden>
                  <Check size={13} strokeWidth={2.25} />
                </span>
              )}
            </span>
          </button>
        );
      })}
    </div>
  );
}
