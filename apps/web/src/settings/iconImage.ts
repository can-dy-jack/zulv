/** 上传的原图最大多大(只是防止拖进来一个巨大的文件把页面卡住)。 */
export const MAX_ICON_SOURCE_BYTES = 4 * 1024 * 1024;
/** 压成方形小图的边长,依次尝试:PNG 编出来超过服务端的 64 KB 上限就换更小的。 */
const SIZES = [128, 64] as const;
/** 编出的 data URL 最长多少(对应服务端解码后 64 KB,留一点余量)。 */
const MAX_DATA_URL_CHARS = 84_000;

export type IconImageError = "notImage" | "tooLarge" | "unreadable" | "tooBig";

export class IconImageFailure extends Error {
  readonly code: IconImageError;
  constructor(code: IconImageError) {
    super(code);
    this.code = code;
  }
}

/** 从原图里居中取一块最大的正方形(显示时是铺满方框,所以这里就裁成方的)。 */
export function squareCrop(
  width: number,
  height: number,
): { sx: number; sy: number; size: number } {
  const size = Math.min(width, height);
  return { sx: Math.floor((width - size) / 2), sy: Math.floor((height - size) / 2), size };
}

const SVG_TAG = /<svg\b[^>]*>/i;
const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
    .exec(tag)
    ?.slice(1, 3)
    .find(Boolean);
const pixels = (value: string | undefined): number | null => {
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/i.exec(value ?? "");
  return match === null || Number(match[1]) <= 0 ? null : Number(match[1]);
};

/**
 * 把 SVG 改成"有明确大小"的:浏览器画没有 width/height 的 SVG(只有 viewBox 的很常见)时,
 * 固有尺寸不确定(有的是 0,有的是 300×150),画出来会被裁歪。这里去掉原来的 width/height,
 * 补上 viewBox(没有就用原来的宽高)和 `edge`×`edge` 的大小,留着默认的"等比居中缩放"。
 * 不是 SVG 返回 null。
 */
export function sizedSvg(text: string, edge: number): string | null {
  const tag = SVG_TAG.exec(text)?.[0];
  if (tag === undefined) return null;
  const width = pixels(attr(tag, "width"));
  const height = pixels(attr(tag, "height"));
  const viewBox =
    attr(tag, "viewBox") ?? (width !== null && height !== null ? `0 0 ${width} ${height}` : null);
  let next = tag
    .replace(/\s(?:width|height|viewBox)\s*=\s*(?:"[^"]*"|'[^']*')/gi, "")
    .replace(/\/?>$/, "");
  if (!/\sxmlns\s*=/i.test(next)) next += ' xmlns="http://www.w3.org/2000/svg"';
  next += ` width="${edge}" height="${edge}"`;
  if (viewBox !== null) next += ` viewBox="${viewBox}"`;
  next += tag.endsWith("/>") ? "/>" : ">";
  return text.replace(tag, next);
}

const isSvg = (file: File): boolean =>
  file.type === "image/svg+xml" || (file.type === "" && /\.svg$/i.test(file.name));

/**
 * 上传的图片统一转成方形小 PNG(data URL):PNG、JPEG、WebP、SVG 都能收,SVG 在这里被画成位图,
 * 不会把脚本带进页面,服务端也就只需要认 PNG。
 */
export async function fileToIconPng(file: File): Promise<string> {
  const svg = isSvg(file);
  if (!svg && !file.type.startsWith("image/")) throw new IconImageFailure("notImage");
  if (file.size > MAX_ICON_SOURCE_BYTES) throw new IconImageFailure("tooLarge");
  const svgText = svg ? await file.text() : null;
  if (svg && sizedSvg(svgText ?? "", SIZES[0]) === null) throw new IconImageFailure("unreadable");
  // 页面的 CSP 只放行 data: 的图片(img-src 没有 blob:),所以一律用 data URL 加载,不用 object URL
  const source = svgText === null ? await readAsDataUrl(file) : null;
  for (const edge of SIZES) {
    const image = await loadImage(source ?? svgDataUrl(sizedSvg(svgText ?? "", edge) ?? ""));
    const canvas = document.createElement("canvas");
    canvas.width = edge;
    canvas.height = edge;
    const context = canvas.getContext("2d");
    if (context === null) throw new IconImageFailure("unreadable");
    // SVG 每个目标边长各自改一份大小再画(矢量,放缩不糊);位图居中裁成正方形再缩
    if (svg) context.drawImage(image, 0, 0, edge, edge);
    else {
      const { sx, sy, size } = squareCrop(image.naturalWidth, image.naturalHeight);
      context.drawImage(image, sx, sy, size, size, 0, 0, edge, edge);
    }
    let dataUrl: string;
    try {
      dataUrl = canvas.toDataURL("image/png");
    } catch {
      throw new IconImageFailure("unreadable");
    }
    if (dataUrl.length <= MAX_DATA_URL_CHARS) return dataUrl;
  }
  throw new IconImageFailure("tooBig");
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new IconImageFailure("unreadable"));
    reader.onerror = () => reject(new IconImageFailure("unreadable"));
    reader.readAsDataURL(file);
  });
}

/** SVG 文本 → data URL(按 UTF-8 编成 base64,中文等非 ASCII 字符也不会乱)。 */
export function svgDataUrl(svg: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(svg)) binary += String.fromCharCode(byte);
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

async function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  try {
    await image.decode();
  } catch {
    throw new IconImageFailure("unreadable");
  }
  return image;
}
