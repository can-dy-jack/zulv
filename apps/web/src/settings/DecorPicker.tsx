import { Check } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { useTheme } from "../theme/index.ts";
import { ART } from "../theme/decor/art.tsx";
import { decorController, useDecorSelection } from "../theme/decor/controller.ts";
import { particleSwatch } from "../theme/decor/particles.ts";
import { DECOR_PRESETS, NO_DECOR } from "../theme/decor/presets.ts";
import type { DecorSlotName } from "../theme/decor/types.ts";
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

const PREVIEW_MAX_HEIGHT: Readonly<Record<DecorSlotName, number>> = {
  "window-top": 24,
  "window-top-right": 42,
  "window-side-right": 44,
  "window-bottom-right": 40,
  "sidebar-header": 26,
  "sidebar-footer": 32,
};

/** 「设置 → 外观」里的装饰选择器:"无" + 每个预设一张卡片,缩略图按真实槽位微缩排布,一眼区分不同构图。 */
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
        const items = decor?.ornaments ?? [];
        const hasWindowCorners = items.some(
          (item) =>
            item.slot === "window-top-right" ||
            item.slot === "window-side-right" ||
            item.slot === "window-bottom-right",
        );
        const top = items.filter((item) => item.slot === "window-top");
        const topRight = items.filter((item) => item.slot === "window-top-right");
        const sideRight = items.filter((item) => item.slot === "window-side-right");
        const bottomRight = items.filter((item) => item.slot === "window-bottom-right");
        const sidebar = items.filter(
          (item) => item.slot === "sidebar-header" || item.slot === "sidebar-footer",
        );

        const renderItem = (
          item: (typeof items)[number],
          index: number,
          className: string | undefined,
        ) => {
          const art = ART[item.art];
          if (art === undefined) return null;
          const height = Math.min(PREVIEW_MAX_HEIGHT[item.slot], item.size ?? art.size);
          return (
            <span
              key={`${item.slot}-${item.art}-${index}`}
              className={className}
              style={item.rotate === undefined ? undefined : { rotate: `${item.rotate}deg` }}
            >
              <art.Component size={height} />
            </span>
          );
        };

        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            className={styles.card}
            onClick={() => decorController.setDecor(id)}
          >
            <span
              className={styles.stage}
              data-composed={hasWindowCorners ? "" : undefined}
              aria-hidden
            >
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
              {top.map((item, index) => renderItem(item, index, styles.top))}
              {topRight.map((item, index) => renderItem(item, index, styles.topRight))}
              {sideRight.map((item, index) => renderItem(item, index, styles.sideRight))}
              {bottomRight.map((item, index) => renderItem(item, index, styles.bottomRight))}
              {sidebar.map((item, index) =>
                renderItem(item, index, hasWindowCorners ? styles.cornerLeft : styles.ornament),
              )}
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
