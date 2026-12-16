/**
 * 新标签页里的"最近访问":本机偏好(`zulv.browser.recent`),按最近一次打开排序,同一地址只留一条。
 * 纯函数(add/parse)有测试,读写 localStorage 的两个函数是薄包装。
 */

export interface RecentPage {
  readonly url: string;
  readonly title: string;
  readonly at: number;
}

export const MAX_RECENT_PAGES = 12;
const STORAGE_KEY = "zulv.browser.recent";

const isWeb = (url: string) => /^https?:\/\//i.test(url);

/** 记一次访问:放到最前面;标题为空时沿用之前记的。 */
export function addRecent(
  list: ReadonlyArray<RecentPage>,
  page: RecentPage,
  max = MAX_RECENT_PAGES,
): RecentPage[] {
  if (!isWeb(page.url)) return [...list];
  const previous = list.find((item) => item.url === page.url);
  const title = page.title !== "" ? page.title : (previous?.title ?? "");
  return [{ ...page, title }, ...list.filter((item) => item.url !== page.url)].slice(0, max);
}

export function parseRecent(value: unknown): RecentPage[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter(
      (item): item is RecentPage =>
        typeof item === "object" &&
        item !== null &&
        typeof item.url === "string" &&
        isWeb(item.url) &&
        item.url.length <= 4096 &&
        typeof item.title === "string" &&
        typeof item.at === "number",
    )
    .map((item) => ({ url: item.url, title: item.title.slice(0, 300), at: item.at }))
    .slice(0, MAX_RECENT_PAGES);
}

export function loadRecent(): RecentPage[] {
  try {
    return parseRecent(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]"));
  } catch {
    return [];
  }
}

export function rememberRecent(page: RecentPage): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(addRecent(loadRecent(), page)));
  } catch {
    // 存不下就算了:只是新标签页里少一条
  }
}
