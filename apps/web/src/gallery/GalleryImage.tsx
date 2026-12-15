import type { ComponentProps } from "react";
import { GALLERY_ATTR, openGalleryFrom } from "./galleryStore.ts";
import styles from "./GalleryImage.module.css";

/**
 * 可以点开画廊的图片:点击(或聚焦后回车 / 空格)打开大图查看器。图片包在链接里(`[![x](a)](link)`)时
 * 点击留给链接,不开画廊。同一个 `data-gallery-scope` 里的图片会一起进画廊,可以前后翻。
 */
export function GalleryImage({ className, ...props }: ComponentProps<"img">) {
  const open = (image: HTMLImageElement) => {
    if (image.closest("a") === null) openGalleryFrom(image);
  };
  return (
    <img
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
