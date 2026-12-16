import { useLayoutEffect, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import type { PickResult } from "./picker.ts";
import styles from "./AnnotationCard.module.css";

/**
 * 选中元素 / 区域后弹出的小卡片:截图预览、选中了什么、一句说明,确认后发给输入框。
 * 网页盖在标签页上面(固定层),所以卡片 portal 到 body、按占位元素的位置摆在它底部中间。
 */
export function AnnotationCard({
  anchor,
  result,
  preview,
  onConfirm,
  onCancel,
}: {
  /** 网页的占位元素(卡片摆在它的底部)。 */
  readonly anchor: HTMLElement;
  readonly result: PickResult;
  /** 截图的 data URL;截图失败是 null。 */
  readonly preview: string | null;
  readonly onConfirm: (note: string) => void;
  readonly onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [note, setNote] = useState("");
  const [box, setBox] = useState(() => anchor.getBoundingClientRect());
  // 分栏拖动、窗口缩放时跟着占位元素走
  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => setBox(anchor.getBoundingClientRect()));
    observer.observe(anchor);
    const onResize = () => setBox(anchor.getBoundingClientRect());
    window.addEventListener("resize", onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
    };
  }, [anchor]);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onCancel();
    } else if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      onConfirm(note);
    }
  };
  const width = Math.max(240, Math.min(420, box.width - 24));
  const what =
    result.kind === "element"
      ? result.selector
      : t("browser.pick.regionSize", {
          width: Math.round(result.rect.width),
          height: Math.round(result.rect.height),
        });
  return createPortal(
    <div
      className={`${styles.root} no-drag`}
      role="dialog"
      aria-label={t("browser.pick.title")}
      data-browser-annotation
      style={{
        left: box.left + (box.width - width) / 2,
        bottom: Math.max(8, window.innerHeight - box.bottom + 12),
        width,
      }}
    >
      {preview !== null && <img className={styles.preview} src={preview} alt="" />}
      <div className={styles.what} title={what}>
        {what}
      </div>
      <textarea
        className={styles.note}
        value={note}
        rows={2}
        autoFocus
        placeholder={t("browser.pick.notePlaceholder")}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className={styles.actions}>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {t("common.cancel")}
        </Button>
        <Button size="sm" variant="primary" onClick={() => onConfirm(note)}>
          {t("browser.pick.add")}
        </Button>
      </div>
    </div>,
    document.body,
  );
}
