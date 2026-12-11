import { useEffect, useRef } from "react";

/** 输入框草稿按线程(新线程页是 `NEW_THREAD_DRAFT_KEY`)记在 localStorage,切线程、刷新后还在。 */
const STORAGE_KEY = "zulv.composer-drafts";
/** 最多记这么多份草稿(按最近改动),免得 localStorage 越积越多。 */
export const MAX_REMEMBERED_DRAFTS = 50;
const SAVE_DELAY_MS = 300;

export const NEW_THREAD_DRAFT_KEY = "new";
export const threadDraftKey = (threadId: string): string => `thread:${threadId}`;

export interface StoredDraft {
  readonly text: string;
  readonly at: number;
}

/** 读回来的东西不可信(旧版本、手改过):逐项校验,认不出的丢掉。纯函数,方便测试。 */
export function parseDrafts(value: unknown): Record<string, StoredDraft> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const drafts: Record<string, StoredDraft> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { text, at } = entry as { text?: unknown; at?: unknown };
    if (typeof text !== "string" || text === "") continue;
    drafts[key] = { text, at: typeof at === "number" ? at : 0 };
  }
  return drafts;
}

/** 写进去之前:空草稿删掉,超出上限的丢掉最旧的。纯函数,方便测试。 */
export function withDraft(
  drafts: Readonly<Record<string, StoredDraft>>,
  key: string,
  text: string,
  at: number,
): Record<string, StoredDraft> {
  const next = { ...drafts };
  if (text.trim() === "") delete next[key];
  else next[key] = { text, at };
  return Object.fromEntries(
    Object.entries(next)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, MAX_REMEMBERED_DRAFTS),
  );
}

function readAll(): Record<string, StoredDraft> {
  try {
    return parseDrafts(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"));
  } catch {
    return {};
  }
}

export const loadDraft = (key: string): string => readAll()[key]?.text ?? "";

export function saveDraft(key: string, text: string): void {
  const before = readAll();
  if (before[key]?.text === text || (before[key] === undefined && text.trim() === "")) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(withDraft(before, key, text, Date.now())));
  } catch {
    // 存不下就算了:只是少了"刷新后草稿还在"
  }
}

/** 输入框里调用:草稿变了稍等一下就存;卸载(切线程)和关页面时立刻存。`key` 不传就不记。 */
export function usePersistedDraft(key: string | undefined, draft: string): void {
  const latest = useRef({ key, draft });
  latest.current = { key, draft };
  useEffect(() => {
    if (key === undefined) return;
    const timer = setTimeout(() => saveDraft(key, draft), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key, draft]);
  useEffect(() => {
    const flush = () => {
      const { key: current, draft: text } = latest.current;
      if (current !== undefined) saveDraft(current, text);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, []);
}
