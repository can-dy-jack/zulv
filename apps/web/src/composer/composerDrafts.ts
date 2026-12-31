import { useEffect, useRef } from "react";
import { livePastes, MAX_PERSISTED_PASTE_CHARS, parsePastes, type Paste } from "./pastedText.ts";

/** 输入框草稿按线程(新线程页是 `NEW_THREAD_DRAFT_KEY`)记在 localStorage,切线程、刷新后还在。 */
const STORAGE_KEY = "zulv.composer-drafts";
/** 最多记这么多份草稿(按最近改动),免得 localStorage 越积越多。 */
export const MAX_REMEMBERED_DRAFTS = 50;
const SAVE_DELAY_MS = 300;

export const NEW_THREAD_DRAFT_KEY = "new";
export const threadDraftKey = (threadId: string): string => `thread:${threadId}`;
/** "回退并重写"时改到一半的消息单独一份,原来的草稿不动。 */
export const rewindDraftKey = (key: string, nonce: string): string => `${key}:rewind:${nonce}`;

export interface StoredDraft {
  readonly text: string;
  readonly at: number;
  /** 草稿里收起的长粘贴(占位符对应的原文),见 `pastedText.ts`。 */
  readonly pastes?: ReadonlyArray<Paste>;
  /** 这份草稿要作为目标发出。 */
  readonly goal?: true;
}

export interface LoadedDraft {
  readonly text: string;
  readonly pastes: ReadonlyArray<Paste>;
  readonly goal: boolean;
}

/** 读回来的东西不可信(旧版本、手改过):逐项校验,认不出的丢掉。纯函数,方便测试。 */
export function parseDrafts(value: unknown): Record<string, StoredDraft> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
  const drafts: Record<string, StoredDraft> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { text, at, pastes, goal } = entry as Record<string, unknown>;
    if (typeof text !== "string" || text === "") continue;
    const live = livePastes(text, parsePastes(pastes));
    drafts[key] = {
      text,
      at: typeof at === "number" ? at : 0,
      ...(live.length > 0 ? { pastes: live } : {}),
      ...(goal === true ? { goal } : {}),
    };
  }
  return drafts;
}

/** 写进去之前:空草稿删掉,超出上限的丢掉最旧的。纯函数,方便测试。 */
export function withDraft(
  drafts: Readonly<Record<string, StoredDraft>>,
  key: string,
  text: string,
  at: number,
  pastes: ReadonlyArray<Paste> = [],
  goal = false,
): Record<string, StoredDraft> {
  const next = { ...drafts };
  const live = livePastes(text, pastes);
  const tooBig =
    live.reduce((sum, paste) => sum + paste.text.length, 0) > MAX_PERSISTED_PASTE_CHARS;
  if (text.trim() === "" || tooBig) delete next[key];
  else
    next[key] = {
      text,
      at,
      ...(live.length > 0 ? { pastes: live } : {}),
      ...(goal ? { goal } : {}),
    };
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

export function loadDraft(key: string): LoadedDraft {
  const stored = readAll()[key];
  return { text: stored?.text ?? "", pastes: stored?.pastes ?? [], goal: stored?.goal === true };
}

export function saveDraft(
  key: string,
  text: string,
  pastes: ReadonlyArray<Paste> = [],
  goal = false,
): void {
  const before = readAll();
  const live = livePastes(text, pastes);
  const same =
    before[key]?.text === text &&
    (before[key]?.goal === true) === goal &&
    JSON.stringify(before[key]?.pastes ?? []) === JSON.stringify(live);
  if (same || (before[key] === undefined && text.trim() === "")) return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(withDraft(before, key, text, Date.now(), pastes, goal)),
    );
  } catch {
    // 存不下就算了:只是少了"刷新后草稿还在"
  }
}

/** 输入框里调用:草稿变了稍等一下就存;换草稿、卸载(切线程)和关页面时立刻存。 */
export function usePersistedDraft(
  key: string,
  draft: string,
  pastes: ReadonlyArray<Paste>,
  goal: boolean,
): void {
  // 在 effect 里更新:换 `key` 时下面的清理先跑,拿到的还是旧草稿那一份
  const latest = useRef({ key, draft, pastes, goal });
  useEffect(() => {
    latest.current = { key, draft, pastes, goal };
    const timer = setTimeout(() => saveDraft(key, draft, pastes, goal), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [key, draft, pastes, goal]);
  useEffect(() => {
    const flush = () => {
      const { key: current, draft: text, pastes: held, goal: on } = latest.current;
      saveDraft(current, text, held, on);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [key]);
}
