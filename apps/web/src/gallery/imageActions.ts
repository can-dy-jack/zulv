import { saveBlob } from "../ui/saveBlob.ts";
import type { GalleryItem } from "./galleryStore.ts";

const EXTENSIONS: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/avif": "avif",
  "image/bmp": "bmp",
};

const HAS_EXTENSION = /\.[A-Za-z0-9]{2,5}$/;

export const isDataUrl = (src: string): boolean => src.startsWith("data:image/");
export const isRemoteUrl = (src: string): boolean => /^https?:\/\//i.test(src);

/** `data:image/png;base64,...` 的 MIME;不是图片 data URL 返回 null。 */
export function dataUrlMime(src: string): string | null {
  const match = /^data:(image\/[\w.+-]+)[;,]/i.exec(src);
  return match === null ? null : match[1]!.toLowerCase();
}

/** 下载用的文件名:alt 本身像文件名(附件名)就用它,其次取网址最后一段,都不行就按 MIME 起一个。 */
export function imageFilename(item: GalleryItem): string {
  const alt = item.alt.trim();
  if (alt !== "" && HAS_EXTENSION.test(alt) && !/[\\/]/.test(alt)) return alt;
  if (isRemoteUrl(item.src)) {
    try {
      const last = decodeURIComponent(new URL(item.src).pathname.split("/").pop() ?? "");
      if (HAS_EXTENSION.test(last)) return last;
    } catch {
      // 地址或转义不合法:退回下面按 MIME 起名
    }
  }
  const extension = EXTENSIONS[dataUrlMime(item.src) ?? ""] ?? "png";
  return `image.${extension}`;
}

/** data URL → Blob(不走 fetch:页面的 CSP 不一定放行 data: 的 connect)。 */
export function dataUrlToBlob(src: string): Blob {
  const comma = src.indexOf(",");
  const header = src.slice(0, comma);
  const body = src.slice(comma + 1);
  const mime = dataUrlMime(src) ?? "application/octet-stream";
  if (!/;base64/i.test(header)) return new Blob([decodeURIComponent(body)], { type: mime });
  const binary = atob(body);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime });
}

/** 只有 data URL 能保存/复制:远程图片跨域,画布会被污染,`download` 属性也不生效(改成"打开原图")。 */
export const canSave = (item: GalleryItem): boolean => isDataUrl(item.src);

export function downloadImage(item: GalleryItem) {
  saveBlob(dataUrlToBlob(item.src), imageFilename(item));
}

/** 复制图片本体;剪贴板只认 PNG,其他格式先过一遍画布。 */
export async function copyImage(item: GalleryItem): Promise<void> {
  const blob = dataUrlToBlob(item.src);
  const png = blob.type === "image/png" ? blob : await rasterize(item.src);
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

async function rasterize(src: string): Promise<Blob> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image load failed"));
    img.src = src;
  });
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth || 1024;
  canvas.height = image.naturalHeight || 768;
  const context = canvas.getContext("2d");
  if (context === null) throw new Error("no 2d context");
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (png === null) throw new Error("toBlob failed");
  return png;
}
