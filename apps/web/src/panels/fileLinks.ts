import { createContext } from "react";

/** 要在右侧面板打开的文件:`path` 相对线程的工作目录,`line` 从 1 开始。 */
export interface FileTarget {
  readonly path: string;
  readonly line: number | null;
}

/**
 * 对话里能点开文件的地方(agent 回复里的路径、工具行、用户消息里的 `@` 引用)用它打开右侧面板;
 * 没有(设置里的 Markdown 预览、只读连接)就不渲染成可点的。`cwd` 用来把工作目录里的绝对路径转成相对的。
 */
export const FileLinkContext = createContext<{
  readonly cwd: string;
  readonly open: (target: FileTarget) => void;
} | null>(null);

/** `:12`、`:12:5`、`#L12`、`#L12-L20`、`#L12C3`(行号在第一组)。 */
const POSITION = /(?::(\d+)(?::\d+)?|#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?)$/;
const EXTENSION = /\.[A-Za-z0-9_+-]{1,12}$/;
/** 能在文件标签页里看的图片和视频;工作目录外只认这些。 */
const MEDIA = /\.(png|jpe?g|gif|webp|mp4|webm)$/i;
/** 本地文件的地址(`file://`、盘符开头);不能原样写进页面。 */
const LOCAL_URL = /^(file:\/\/|[A-Za-z]:(\/|\\|%5C))/i;
export const isLocalUrl = (url: string): boolean => LOCAL_URL.test(url);
/** 没有扩展名但一看就是文件的名字。 */
const EXTENSIONLESS = new Set([
  "Dockerfile",
  "Makefile",
  "Justfile",
  "Procfile",
  "Gemfile",
  "Rakefile",
  "LICENSE",
  "README",
  "CODEOWNERS",
]);
/** `v1.2.3`、`1.0`:版本号,不是文件。 */
const VERSION = /^v?\d+(\.\d+)+$/;

/** Windows 的盘符开头(`C:/`、`c:\`):不是网址的协议(没有一个字母的协议)。 */
const DRIVE = /^[A-Za-z]:[\\/]/;

/**
 * 一段文字(行内代码、链接地址)是不是工作目录里的文件路径(判断规则较宽松):得有 `/`(或带行号);
 * 最后一段要像文件名(有扩展名,或是 Makefile 这类);不是域名、版本号、
 * `...` 省略的路径;`../`、`~/` 和工作目录外的绝对路径不算。工作目录里的绝对路径转成相对的。
 * 例外:工作目录外的图片和视频(绝对路径)也算,原样带着绝对路径,服务端只放行对话里出现过的。
 * Windows 的路径(`C:\repo\src\a.ts:12`、`file:///C:/repo/a.ts`)也认,和工作目录比较时不分大小写。
 */
export function fileTarget(raw: string, cwd: string): FileTarget | null {
  let text = raw.trim().replaceAll("\\", "/");
  if (text === "" || /[\s`<>"'|*?]/.test(text) || text.length > 1024) return null;
  if (text.startsWith("file://")) text = safeDecode(text.slice("file://".length));
  // `file:///C:/x` 去掉协议后是 `/C:/x`
  if (/^\/[A-Za-z]:\//.test(text)) text = text.slice(1);
  const position = POSITION.exec(text);
  const line = position === null ? null : Number(position[1] ?? position[2]);
  let path = position === null ? text : text.slice(0, position.index);
  const drive = DRIVE.test(path);
  if (path.startsWith("/") || drive) {
    const root = cwd.replaceAll("\\", "/").replace(/\/+$/, "");
    const inside = drive
      ? path.toLowerCase().startsWith(`${root.toLowerCase()}/`)
      : path.startsWith(`${root}/`);
    if (!inside)
      return MEDIA.test(path) && !path.startsWith("//") && !path.includes("/../")
        ? { path, line: null }
        : null;
    path = path.slice(root.length + 1);
  } else if (!path.includes("/") && position === null) return null;
  path = path.replace(/^(\.\/)+/, "");
  if (path === "" || path.endsWith("/") || path.includes("...")) return null;
  const segments = path.split("/");
  if (segments.some((segment) => segment === ".." || segment === "") || path.startsWith("~"))
    return null;
  const first = segments[0]!;
  // `github.com/a/b`、`example.com/x.html`:第一段像域名(不是 `.github` 这种点开头的目录)
  if (segments.length > 1 && !first.startsWith(".") && first.includes(".")) return null;
  const name = segments.at(-1)!;
  if (VERSION.test(name) || /^[a-z][a-z\d+.-]*:/i.test(path)) return null;
  if (!EXTENSION.test(name) && !EXTENSIONLESS.has(name)) return null;
  return { path, line: line !== null && line > 0 ? line : null };
}

/**
 * Markdown 链接(和图片)的地址:相对路径、绝对路径(或 `file://`)才可能是文件;`http:`、`mailto:`、`#锚点`、`//host` 不是。
 * 写成链接就是在指一个文件,所以光秃秃的文件名(`[README](README.md)`)也算。
 */
export function hrefTarget(href: string, cwd: string): FileTarget | null {
  if (href.startsWith("#") || href.startsWith("//")) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(href) && !href.startsWith("file://") && !DRIVE.test(href))
    return null;
  // 链接地址是 URL 编码过的:绝对路径交给 fileTarget 在检查空白之后再解码,带空格的文件名才认得出
  if (href.startsWith("file://")) return fileTarget(href, cwd);
  if (href.startsWith("/")) return fileTarget(`file://${href}`, cwd);
  const decoded = safeDecode(href).replace(/^(\.\/)+/, "");
  if (DRIVE.test(decoded)) return fileTarget(decoded, cwd);
  if (!decoded.includes("/") && !POSITION.test(decoded))
    return EXTENSION.test(decoded) && !/[\s`<>"'|*?]/.test(decoded)
      ? { path: decoded, line: null }
      : null;
  return fileTarget(decoded, cwd);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** 用户消息拆成文字和 `@` 引用(输入框插入的 `@相对路径`、`@"带 空格"`);文件夹(结尾 `/`)不算。 */
export type MentionSegment =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "mention"; readonly text: string; readonly path: string };

// 不加引号的路径遇到空白、引号或中文标点就结束(中文里常常不空格就接着写)
const MENTION = /(^|\s)@(?:"((?:[^"\\]|\\.)+)"|([^\s"，。；：！？、（）]+))/g;

export function mentionSegments(text: string): MentionSegment[] {
  const segments: MentionSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(MENTION)) {
    const lead = match[1]!;
    const start = match.index + lead.length;
    const quoted = match[2] !== undefined;
    // 句末的标点不算路径的一部分(加了引号的原样)
    const path = quoted ? match[2]!.replaceAll('\\"', '"') : match[3]!.replace(/[,.;:!?)]+$/, "");
    if (path === "" || path.endsWith("/") || !(path.includes("/") || EXTENSION.test(path)))
      continue;
    const raw = quoted ? match[0].slice(lead.length) : `@${path}`;
    if (start > cursor) segments.push({ type: "text", text: text.slice(cursor, start) });
    segments.push({ type: "mention", text: raw, path });
    cursor = start + raw.length;
  }
  if (cursor < text.length) segments.push({ type: "text", text: text.slice(cursor) });
  return segments;
}

/**
 * 读、改文件的工具行标题里(`Read src/a.ts`、`edit /abs/path`、`Read package.json`)最后一个像文件路径的词。
 * 工具本身就是在读写文件,所以根目录下光秃秃的文件名(有扩展名)也算。
 */
export function toolTarget(title: string, cwd: string): FileTarget | null {
  const words = title.split(/\s+/).map((word) => word.replace(/^[`'"(]+|[`'"),:]+$/g, ""));
  for (let index = words.length - 1; index >= 0; index -= 1) {
    const word = words[index]!;
    const target =
      fileTarget(word, cwd) ??
      (!word.includes("/") && EXTENSION.test(word) && !VERSION.test(word) && !/^[.]/.test(word)
        ? { path: word, line: null }
        : null);
    if (target !== null) return target;
  }
  return null;
}
