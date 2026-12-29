import type { Attachment } from "@zulv/contracts";
import { useEffect, useRef, useState } from "react";
import { rewindDraftKey, saveDraft, threadDraftKey } from "../composer/composerDrafts.ts";
import { seedFiles, updateFiles } from "../composer/composerFiles.ts";

/**
 * 正在"回退并重写"哪条消息。按线程记在 localStorage,切走再回来、刷新后还在;
 * 改到一半的文字和附件在它自己的那份草稿里(`rewindDraftKey`)。
 */
const STORAGE_KEY = "zulv.composer-rewinds";

export interface RewindSession {
  readonly nonce: string;
  readonly runId: string;
  readonly restoreFiles: boolean;
}

function readAll(): Record<string, RewindSession> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const sessions: Record<string, RewindSession> = {};
    for (const [threadId, entry] of Object.entries(value)) {
      const { nonce, runId, restoreFiles } = (entry ?? {}) as Record<string, unknown>;
      if (typeof nonce === "string" && typeof runId === "string")
        sessions[threadId] = { nonce, runId, restoreFiles: restoreFiles === true };
    }
    return sessions;
  } catch {
    return {};
  }
}

export const loadRewind = (threadId: string): RewindSession | null => readAll()[threadId] ?? null;

export function saveRewind(threadId: string, session: RewindSession | null): void {
  const sessions = readAll();
  if (session === null) {
    if (sessions[threadId] === undefined) return;
    delete sessions[threadId];
  } else sessions[threadId] = session;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(sessions));
  } catch {
    // 存不下就算了:切走后回退状态不保留
  }
}

export function useRewindSession(threadId: string) {
  const [session, setSession] = useState(() => loadRewind(threadId));
  useEffect(() => saveRewind(threadId, session), [threadId, session]);

  // 结束(发送、取消)后清掉那份草稿。放在 effect 里:输入框换草稿时还会写一次旧的,要排在它后面
  const previous = useRef(session?.nonce);
  useEffect(() => {
    const ended = previous.current;
    previous.current = session?.nonce;
    if (ended === undefined || ended === session?.nonce) return;
    const slot = rewindDraftKey(threadDraftKey(threadId), ended);
    saveDraft(slot, "");
    updateFiles(slot, () => []);
  }, [threadId, session?.nonce]);

  /** 开始回退:把那条消息放进这次回退的草稿。 */
  const begin = (
    nonce: string,
    message: {
      readonly runId: string;
      readonly text: string;
      readonly attachments: ReadonlyArray<Attachment>;
    },
  ) => {
    const slot = rewindDraftKey(threadDraftKey(threadId), nonce);
    saveDraft(slot, message.text);
    seedFiles(slot, message.attachments);
    setSession({ nonce, runId: message.runId, restoreFiles: false });
  };

  return [session, setSession, begin] as const;
}
