import { useRef, type ComponentProps } from "react";
import { GALLERY_ATTR, openGalleryFrom } from "./galleryStore.ts";
import styles from "./GalleryImage.module.css";
import { useDecodedImage } from "./useDecodedImage.ts";

/**
 * 可以点开画廊的图片:点击(或聚焦后回车 / 空格)打开大图查看器。图片包在链接里(`[![x](a)](link)`)时
 * 点击留给链接,不开画廊。同一个 `data-gallery-scope` 里的图片会一起进画廊,可以前后翻。
 * 图片先在后台加载并解码,就绪后才换成真正的 <img> 并淡入(见 useDecodedImage),大图不会卡住主线程;
 * `placeholder` 是尺寸未知的行内图(Markdown):加载期间先占一块固定大小的灰块,也只在快滚进可视区时才开始加载。
 */
export function GalleryImage({
  className,
  placeholder = false,
  ...props
}: ComponentProps<"img"> & { readonly placeholder?: boolean }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const ready = useDecodedImage(props.src, {
    referrerPolicy: props.referrerPolicy,
    lazy: placeholder,
    anchor,
  });
  if (!ready) return placeholder ? <span ref={anchor} className={styles.placeholder} /> : null;
  const open = (image: HTMLImageElement) => {
    if (image.closest("a") === null) openGalleryFrom(image);
  };
  return (
    <img
      decoding="async"
      {...props}
      {...{ [GALLERY_ATTR]: "" }}
      className={className === undefined ? styles.trigger : `${styles.trigger} ${className}`}
      role="button"
      tabIndex={0}
      onClick={(event) => open(event.currentTarget)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open(event.currentTarget);
      }}
    />
  );
}
