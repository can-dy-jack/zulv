import { useSyncExternalStore } from "react";

export interface GalleryItem {
  readonly src: string;
  readonly alt: string;
}

export interface GalleryState {
  readonly items: ReadonlyArray<GalleryItem>;
  readonly index: number;
}

/** 能进画廊的图片带这个属性;`SCOPE_ATTR` 圈出一组(一个线程的时间线),组内的图片可以前后翻。 */
export const GALLERY_ATTR = "data-gallery";
export const SCOPE_ATTR = "data-gallery-scope";

/**
 * 把一组图片(文档顺序)整理成画廊:没有地址的(还在加载的附件)去掉,`current` 在里面的位置作为起始下标。
 * `current` 不在列表里(或自己没有地址)时只放它自己。
 */
export function pickGallery(
  sources: ReadonlyArray<GalleryItem>,
  current: number,
): GalleryState | null {
  const items: GalleryItem[] = [];
  let index = -1;
  sources.forEach((source, position) => {
    if (source.src === "") return;
    if (position === current) index = items.length;
    items.push(source);
  });
  return index < 0 ? null : { items, index };
}

let state: GalleryState | null = null;
const listeners = new Set<() => void>();

function publish(next: GalleryState | null) {
  state = next;
  for (const listener of listeners) listener();
}

export function openGallery(next: GalleryState) {
  publish(next);
}

export function closeGallery() {
  if (state !== null) publish(null);
}

export function goToImage(index: number) {
  if (state !== null && index !== state.index && index >= 0 && index < state.items.length)
    publish({ ...state, index });
}

export const currentGallery = (): GalleryState | null => state;

export function useGallery(): GalleryState | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => null,
  );
}

const itemOf = (image: HTMLImageElement): GalleryItem => ({
  src: image.currentSrc || image.src,
  alt: image.alt,
});

/** 从被点的那张图打开画廊:同一个 scope 里的所有图片(按页面顺序)一起进去,没有 scope 就只有它自己。 */
export function openGalleryFrom(image: HTMLImageElement) {
  const scope = image.closest(`[${SCOPE_ATTR}]`);
  const images =
    scope === null
      ? [image]
      : Array.from(scope.querySelectorAll<HTMLImageElement>(`img[${GALLERY_ATTR}]`));
  const picked = pickGallery(images.map(itemOf), images.indexOf(image));
  if (picked !== null) openGallery(picked);
}
