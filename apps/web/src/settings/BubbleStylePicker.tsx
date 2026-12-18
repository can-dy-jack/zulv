import { Check } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { BUBBLE_STYLES, bubbleStyleController, useBubbleStyle } from "../thread/bubbleStyle.ts";
import bubbleStyles from "../thread/userBubble.module.css";
import styles from "./BubbleStylePicker.module.css";

/** 「设置 → 外观」里的消息气泡样式选择器:每张卡片直接复用时间线的真实气泡样式作实时缩略预览。 */
export function BubbleStylePicker() {
  const { t } = useTranslation();
  const current = useBubbleStyle();
  const sampleText = t("appearance.bubblePreviewSample");

  return (
    <div className={styles.grid} role="radiogroup" aria-label={t("appearance.bubbleStyle")}>
      {BUBBLE_STYLES.map((style) => {
        const selected = current === style;
        const label = t(`appearance.bubbleStyles.${style}`);
        return (
          <button
            key={style}
            type="button"
            role="radio"
            aria-checked={selected}
            className={styles.card}
            onClick={() => bubbleStyleController.setStyle(style)}
          >
            <span className={styles.stage} aria-hidden>
              <span className={styles.userRow}>
                <span
                  className={`${bubbleStyles.bubble} ${styles.previewBubble}`}
                  data-bubble-style={style}
                  data-preview=""
                >
                  {sampleText}
                </span>
              </span>
              <span className={styles.replyLines}>
                <span className={styles.replyLinePrimary} />
                <span className={styles.replyLineSecondary} />
              </span>
            </span>
            <span className={styles.footer}>
              <span className={styles.label}>{label}</span>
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
