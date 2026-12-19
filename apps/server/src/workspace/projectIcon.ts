import { isScratchProject, type Project } from "@zulv/contracts";
import { open, readdir, readFile, realpath, stat } from "node:fs/promises";
import { extname, isAbsolute, join, relative, resolve } from "node:path";
import { expandHome } from "./directories.ts";

/** 图标文件的大小上限:它会整个 base64 进一条 RPC 回复。 */
export const MAX_ICON_BYTES = 256 * 1024;
const SOURCE_SCAN_BYTES = 128 * 1024;
const PROJECT_FILE = ".zulv/project.json";
const PROJECT_FILE_MAX_BYTES = 64 * 1024;
const POSITIVE_TTL_MS = 10 * 60 * 1000;
const NEGATIVE_TTL_MS = 60 * 1000;
const CACHE_CAPACITY = 256;

const MIME: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** 按优先级排列:先是项目自己放在约定位置的文件,再去看 HTML/路由源码里声明了哪个。 */
const WELL_KNOWN = [
  "favicon.svg",
  "favicon.ico",
  "favicon.png",
  "public/favicon.svg",
  "public/favicon.ico",
  "public/favicon.png",
  "app/favicon.ico",
  "app/favicon.png",
  "app/icon.svg",
  "app/icon.png",
  "src/favicon.ico",
  "src/favicon.svg",
  "src/app/favicon.ico",
  "src/app/icon.svg",
  "src/app/icon.png",
  "assets/icon.svg",
  "assets/icon.png",
  "assets/logo.svg",
  "assets/logo.png",
  ".idea/icon.svg",
  "icon.svg",
  "icon.png",
  "logo.svg",
  "logo.png",
  "public/icon.svg",
  "public/icon.png",
  "public/logo.svg",
  "public/logo.png",
  "public/apple-touch-icon.png",
  "src/assets/icon.svg",
  "src/assets/icon.png",
  "src/assets/logo.svg",
  "src/assets/logo.png",
  "images/icon.svg",
  "images/icon.png",
  "images/logo.svg",
  "images/logo.png",
  "docs/public/favicon.svg",
  "docs/public/favicon.png",
  "docs/public/favicon.ico",
  "src-tauri/icons/icon.png",
  "src-tauri/icons/128x128.png",
  "src-tauri/icons/icon.ico",
  "build/icon.png",
  "build/icon.ico",
  "resources/icon.png",
  "resources/icon.ico",
  "electron/icon.png",
  "electron/icon.ico",
];

/** Monorepo `apps/*` 子应用里优先查找的精简路径与源码入口(只扫一级目录)。 */
const MAX_MONOREPO_APPS = 8;
const MONOREPO_APP_WELL_KNOWN = [
  "favicon.svg",
  "favicon.ico",
  "favicon.png",
  "public/favicon.svg",
  "public/favicon.ico",
  "public/favicon.png",
  "public/icon.svg",
  "public/icon.png",
  "public/logo.svg",
  "public/logo.png",
  "public/apple-touch-icon.png",
  "app/favicon.ico",
  "app/favicon.png",
  "app/icon.svg",
  "app/icon.png",
  "src/favicon.svg",
  "src/favicon.ico",
  "build/icon.png",
  "build/icon.ico",
  "resources/icon.png",
  "resources/icon.ico",
];
const MONOREPO_APP_SOURCE_FILES = ["index.html", "public/index.html"];

const SOURCE_FILES = [
  "index.html",
  "public/index.html",
  "src/index.html",
  "app/routes/__root.tsx",
  "src/routes/__root.tsx",
  "app/root.tsx",
  "src/root.tsx",
];

/** Flutter 默认的 favicon:排在项目自己声明的图标之后。 */
const FALLBACK = ["web/favicon.png"];

const LINK_TAG = /<link\b[^<>]*>/gi;
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
// JSX/对象字面量写法:`{ rel: "icon", href: "/x.svg" }`
const OBJECT_REL = /\brel\s*:\s*["'](?:[^"']*\s)?icon(?:\s[^"']*)?["']/i;
const OBJECT_HREF = /\bhref\s*:\s*["']([^"'?#]+)/i;

/** 从源码里找出所有声明为图标的 href(去掉查询串和 hash)。 */
export function extractIconHrefs(source: string): string[] {
  const hrefs: string[] = [];
  for (const [tag] of source.matchAll(LINK_TAG)) {
    const attributes = new Map<string, string>();
    for (const [, name, double, single, bare] of tag.slice("<link".length).matchAll(ATTRIBUTE)) {
      const key = name!.toLowerCase();
      if (!attributes.has(key)) attributes.set(key, double ?? single ?? bare ?? "");
    }
    if (!attributes.get("rel")?.toLowerCase().split(/\s+/).includes("icon")) continue;
    const href = attributes.get("href")?.split(/[?#]/, 1)[0];
    // 未加引号的 `{...}` 是 JSX 表达式,不是路径
    if (href && !href.startsWith("{")) hrefs.push(href);
  }
  for (const run of source.split("}")) {
    const href = OBJECT_REL.test(run) ? OBJECT_HREF.exec(run)?.[1] : undefined;
    if (href) hrefs.push(href);
  }
  return hrefs;
}

/** 声明的 href 对应哪些工程内文件:`data:`、`https:`、`//host` 都不是项目文件。 */
function hrefCandidates(href: string): string[] {
  const trimmed = href.trim();
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(trimmed)) return [];
  let clean: string;
  try {
    clean = decodeURIComponent(trimmed.replace(/^\/+/, ""));
  } catch {
    return [];
  }
  return clean === "" || clean.includes("\0") ? [] : [join("public", clean), clean];
}

const outside = (root: string, path: string): boolean => {
  const within = relative(root, path);
  return within.startsWith("..") || isAbsolute(within);
};

/**
 * 是图片、不超限的普通文件才返回它的真实路径。默认还要求(跟随符号链接后)仍在项目根目录内;
 * `confined: false` 只给 admin 手动指定的绝对路径用。
 */
async function usableIcon(
  root: string,
  candidate: string,
  confined = true,
): Promise<string | null> {
  if (!(extname(candidate).toLowerCase() in MIME)) return null;
  const absolute = resolve(root, candidate);
  if (confined && outside(root, absolute)) return null;
  try {
    const real = await realpath(absolute);
    if (confined && outside(root, real)) return null;
    const info = await stat(real);
    return info.isFile() && info.size > 0 && info.size <= MAX_ICON_BYTES ? real : null;
  } catch {
    return null;
  }
}

async function firstUsable(root: string, candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    const found = await usableIcon(root, candidate);
    if (found !== null) return found;
  }
  return null;
}

async function declaredIcon(
  root: string,
  sourceFiles: readonly string[] = SOURCE_FILES,
  baseDir = "",
): Promise<string | null> {
  for (const file of sourceFiles) {
    const relativeFile = baseDir === "" ? file : join(baseDir, file);
    let source: string;
    try {
      const handle = await open(join(root, relativeFile), "r");
      try {
        const buffer = Buffer.alloc(SOURCE_SCAN_BYTES);
        const { bytesRead } = await handle.read(buffer, 0, SOURCE_SCAN_BYTES, 0);
        source = buffer.subarray(0, bytesRead).toString("utf8");
      } finally {
        await handle.close();
      }
    } catch {
      continue;
    }
    const candidates = extractIconHrefs(source)
      .flatMap(hrefCandidates)
      .map((candidate) => (baseDir === "" ? candidate : join(baseDir, candidate)));
    const found = await firstUsable(root, candidates);
    if (found !== null) return found;
  }
  return null;
}

/** 根目录没找到时,轻量扫 `apps/*` 一级子目录(按名称排序、最多前 8 个),适配 monorepo 工程。 */
async function monorepoAppIcon(root: string): Promise<string | null> {
  let entries;
  try {
    entries = await readdir(join(root, "apps"), { withFileTypes: true });
  } catch {
    return null;
  }
  const appDirs = entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort()
    .slice(0, MAX_MONOREPO_APPS);

  for (const dir of appDirs) {
    const appBase = join("apps", dir);
    const found =
      (await firstUsable(
        root,
        MONOREPO_APP_WELL_KNOWN.map((candidate) => join(appBase, candidate)),
      )) ?? (await declaredIcon(root, MONOREPO_APP_SOURCE_FILES, appBase));
    if (found !== null) return found;
  }
  return null;
}

/** 用户手动指定的图标:`~` 和绝对路径可以指到项目外,相对路径相对项目目录且不能出去。 */
async function userIcon(root: string, iconPath: string): Promise<string | null> {
  const expanded = expandHome(iconPath.trim());
  return expanded === "" ? null : usableIcon(root, expanded, !isAbsolute(expanded));
}

/** 项目自己在 `.zulv/project.json` 的 `icon` 字段里声明的图标(相对项目目录)。 */
async function projectFileIcon(root: string): Promise<string | null> {
  try {
    const file = join(root, PROJECT_FILE);
    if ((await stat(file)).size > PROJECT_FILE_MAX_BYTES) return null;
    const icon = (JSON.parse(await readFile(file, "utf8")) as { icon?: unknown }).icon;
    return typeof icon === "string" && icon.trim() !== ""
      ? await usableIcon(root, icon.trim().replace(/^\/+/, ""))
      : null;
  } catch {
    return null;
  }
}

async function realRoot(rootPath: string): Promise<string | null> {
  try {
    return await realpath(rootPath);
  } catch {
    return null;
  }
}

/** 手动指定的图标路径是否可用;设置时用它提前拒绝无效路径。 */
export async function isUsableIconPath(rootPath: string, iconPath: string): Promise<boolean> {
  const root = await realRoot(rootPath);
  return root !== null && (await userIcon(root, iconPath)) !== null;
}

/**
 * 项目的图标文件(绝对路径);找不到返回 null。优先级:用户手动指定 > 项目文件声明 >
 * 常见路径 > 源码里声明的 > monorepo `apps/*` 一级子应用 > 兜底。手动指定的文件不可用(被删了)就继续自动查找。
 */
export async function resolveProjectIconPath(
  rootPath: string,
  iconPath?: string,
): Promise<string | null> {
  const root = await realRoot(rootPath);
  if (root === null) return null;
  return (
    (iconPath === undefined || iconPath === "" ? null : await userIcon(root, iconPath)) ??
    (await projectFileIcon(root)) ??
    (await firstUsable(root, WELL_KNOWN)) ??
    (await declaredIcon(root)) ??
    (await monorepoAppIcon(root)) ??
    (await firstUsable(root, FALLBACK))
  );
}

interface CacheEntry {
  readonly dataUrl: string | null;
  readonly expires: number;
}

/** 解析项目图标并带缓存:命中 10 分钟,没有则 1 分钟(之后文件出现了能很快看到)。 */
export function createProjectIcons(now: () => number = Date.now) {
  const cache = new Map<string, CacheEntry>();

  async function load(project: Project): Promise<string | null> {
    const path = await resolveProjectIconPath(project.rootPath, project.iconPath);
    if (path === null) return null;
    try {
      const bytes = await readFile(path);
      if (bytes.length > MAX_ICON_BYTES) return null;
      const mime = MIME[extname(path).toLowerCase()]!;
      return `data:${mime};base64,${bytes.toString("base64")}`;
    } catch {
      return null;
    }
  }

  return {
    async get(project: Project): Promise<string | null> {
      if (isScratchProject(project)) return null;
      const key = `${project.rootPath}\0${project.iconPath ?? ""}`;
      const hit = cache.get(key);
      if (hit !== undefined && hit.expires > now()) return hit.dataUrl;
      const dataUrl = await load(project);
      cache.delete(key);
      if (cache.size >= CACHE_CAPACITY) cache.delete(cache.keys().next().value!);
      cache.set(key, {
        dataUrl,
        expires: now() + (dataUrl === null ? NEGATIVE_TTL_MS : POSITIVE_TTL_MS),
      });
      return dataUrl;
    },
  };
}

export type ProjectIcons = ReturnType<typeof createProjectIcons>;
