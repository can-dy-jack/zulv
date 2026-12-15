import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  ImageOff,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import { closeGallery, goToImage, type GalleryItem, type GalleryState } from "./galleryStore.ts";
import { canSave, copyImage, downloadImage, isRemoteUrl } from "./imageActions.ts";
import styles from "./GalleryViewer.module.css";
import { useViewport } from "./useViewport.ts";
import { stepIndex } from "./viewport.ts";

/** 一张图:顶栏(计数、说明、缩放和操作按钮)加舞台。按 `key` 重挂,换图时缩放和平移自动复位。 */
function Slide({
  item,
  position,
  total,
  onStep,
}: {
  readonly item: GalleryItem;
  readonly position: number;
  readonly total: number;
  readonly onStep: (delta: number) => void;
}) {
  const { t } = useTranslation();
  const viewport = useViewport(closeGallery);
  const { natural, view, dragging, atFit } = viewport;
  const [failed, setFailed] = useState(false);
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const { zoomIn, zoomOut, toggle } = viewport;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "+" || event.key === "=") zoomIn();
      else if (event.key === "-" || event.key === "_") zoomOut();
      else if (event.key === "0" || event.key === "1") toggle();
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [zoomIn, zoomOut, toggle]);

  const copyToClipboard = () => {
    clearTimeout(timer.current);
    copyImage(item).then(
      () => setCopy("copied"),
      () => setCopy("failed"),
    );
    timer.current = setTimeout(() => setCopy("idle"), 1500);
  };
  const copyLabel =
    copy === "failed"
      ? t("gallery.copyFailed")
      : copy === "copied"
        ? t("common.copied")
        : t("gallery.copyImage");
  const zoomLabel = atFit ? t("gallery.actualSize") : t("gallery.fit");

  return (
    <>
      <header className={styles.header}>
        <div className={`${styles.chip} ${styles.caption}`}>
          {total > 1 && (
            <span className={styles.counter}>
              {position + 1} / {total}
            </span>
          )}
          {item.alt !== "" && (
            <span className={styles.alt} title={item.alt}>
              {item.alt}
            </span>
          )}
          {natural !== null && (
            <span className={styles.dimensions}>
              {natural.width} × {natural.height}
            </span>
          )}
        </div>
        <div className={`${styles.chip} ${styles.toolbar}`}>
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={t("gallery.zoomOut")}
            title={t("gallery.zoomOut")}
            disabled={natural === null || atFit}
            onClick={zoomOut}
          >
            <ZoomOut size={15} strokeWidth={1.75} aria-hidden />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className={styles.percent}
            title={zoomLabel}
            disabled={natural === null}
            onClick={toggle}
          >
            {Math.round(view.scale * 100)}%
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon
            aria-label={t("gallery.zoomIn")}
            title={t("gallery.zoomIn")}
            disabled={natural === null}
            onClick={zoomIn}
          >
            <ZoomIn size={15} strokeWidth={1.75} aria-hidden />
          </Button>
          <span className={styles.divider} aria-hidden />
          {canSave(item) && (
            <>
              <Button
                variant="ghost"
                size="sm"
                icon
                aria-label={copyLabel}
                title={copyLabel}
                onClick={copyToClipboard}
              >
                <CopyIcon copied={copy === "copied"} size={15} />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                icon
                aria-label={t("gallery.download")}
                title={t("gallery.download")}
                onClick={() => downloadImage(item)}
              >
                <Download size={15} strokeWidth={1.75} aria-hidden />
              </Button>
            </>
          )}
          {isRemoteUrl(item.src) && (
            <Button
              variant="ghost"
              size="sm"
              icon
              aria-label={t("gallery.openOriginal")}
              title={t("gallery.openOriginal")}
              onClick={() => window.open(item.src, "_blank", "noopener,noreferrer")}
            >
              <ExternalLink size={15} strokeWidth={1.75} aria-hidden />
            </Button>
          )}
          <DialogClose>
            <Button
              variant="ghost"
              size="sm"
              icon
              aria-label={t("common.close")}
              title={t("common.close")}
            >
              <X size={15} strokeWidth={1.75} aria-hidden />
            </Button>
          </DialogClose>
        </div>
      </header>
      <div
        ref={viewport.stageRef}
        className={styles.stage}
        data-zoomed={!atFit || undefined}
        data-dragging={dragging || undefined}
        {...viewport.pointerHandlers}
      >
        {failed ? (
          <div className={styles.failed} role="alert">
            <ImageOff size={28} strokeWidth={1.5} aria-hidden />
            {t("gallery.loadFailed")}
          </div>
        ) : (
          <img
            src={item.src}
            alt={item.alt}
            draggable={false}
            referrerPolicy="no-referrer"
            className={styles.image}
            data-ready={natural !== null || undefined}
            style={
              natural === null
                ? undefined
                : {
                    width: natural.width,
                    height: natural.height,
                    transform: `translate(-50%, -50%) translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
                  }
            }
            onLoad={(event) =>
              viewport.setNatural({
                width: event.currentTarget.naturalWidth || 800,
                height: event.currentTarget.naturalHeight || 600,
              })
            }
            onError={() => setFailed(true)}
          />
        )}
        {position > 0 && (
          <span className={`${styles.chip} ${styles.nav} ${styles.prev}`}>
            <Button
              variant="ghost"
              round
              icon
              aria-label={t("gallery.previous")}
              title={t("gallery.previous")}
              onClick={() => onStep(-1)}
            >
              <ChevronLeft size={18} strokeWidth={1.75} aria-hidden />
            </Button>
          </span>
        )}
        {position < total - 1 && (
          <span className={`${styles.chip} ${styles.nav} ${styles.next}`}>
            <Button
              variant="ghost"
              round
              icon
              aria-label={t("gallery.next")}
              title={t("gallery.next")}
              onClick={() => onStep(1)}
            >
              <ChevronRight size={18} strokeWidth={1.75} aria-hidden />
            </Button>
          </span>
        )}
      </div>
    </>
  );
}

/** 底部缩略图条:当前这张带强调色边框,换图时滚到可见。 */
function Strip({
  items,
  index,
}: {
  readonly items: ReadonlyArray<GalleryItem>;
  readonly index: number;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current
      ?.querySelector("[data-current]")
      ?.scrollIntoView({ inline: "center", block: "nearest" });
  }, [index]);
  return (
    <div ref={ref} className={styles.strip} role="list" aria-label={t("gallery.thumbnails")}>
      {items.map((item, position) => (
        <button
          // 同一张图可能出现多次,下标就是稳定的 key
          // eslint-disable-next-line react/no-array-index-key
          key={position}
          type="button"
          role="listitem"
          className={styles.thumb}
          data-current={position === index || undefined}
          aria-current={position === index}
          aria-label={item.alt === "" ? `${position + 1}` : item.alt}
          onClick={() => goToImage(position)}
        >
          <img src={item.src} alt="" loading="lazy" decoding="async" draggable={false} />
        </button>
      ))}
    </div>
  );
}

/** 图片画廊:铺满窗口的大图查看器。←/→ 切换,滚轮 / +/- 缩放,拖动平移,双击或 0 切换适配/实际大小,Esc 关闭。 */
export default function GalleryViewer({ state }: { readonly state: GalleryState }) {
  const { t } = useTranslation();
  const { items, index } = state;
  const item = items[index]!;

  const step = (delta: number) => goToImage(stepIndex(index, delta, items.length));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "ArrowLeft") goToImage(stepIndex(index, -1, items.length));
      else if (event.key === "ArrowRight") goToImage(stepIndex(index, 1, items.length));
      else if (event.key === "Home") goToImage(0);
      else if (event.key === "End") goToImage(items.length - 1);
      else return;
      event.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [index, items.length]);

  // 提前把前后两张拉下来(远程图片),翻页时不用等
  useEffect(() => {
    for (const neighbor of [items[index - 1], items[index + 1]])
      if (neighbor !== undefined && isRemoteUrl(neighbor.src)) new Image().src = neighbor.src;
  }, [items, index]);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) closeGallery();
      }}
      title={t("gallery.title")}
      variant="viewer"
    >
      <div className={styles.viewer} data-strip={items.length > 1 || undefined}>
        <Slide key={index} item={item} position={index} total={items.length} onStep={step} />
        {items.length > 1 && <Strip items={items} index={index} />}
      </div>
    </Dialog>
  );
}
