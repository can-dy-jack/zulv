import { isInlineImage, type Attachment } from "@zulv/contracts";
import { useSyncExternalStore } from "react";
import { attachmentDataUrl } from "./attachments.ts";
import { MAX_REMEMBERED_DRAFTS } from "./composerDrafts.ts";

/**
 * 输入框里的附件,按草稿位置放在组件外面:切线程、换页面后还在,切走时没传完的照样记到原来那份里。
 * 传好的附件元数据另记在 localStorage,刷新后也能取回(没传完和传失败的只在内存里)。
 */
const STORAGE_KEY = "zulv.composer-attachments";

/** 输入框里的一个附件:图片有缩略图,文件显示图标、名字和大小。 */
export interface ComposerFile {
  readonly key: string;
  readonly name: string;
  readonly image: boolean;
  readonly size: number;
  readonly preview: string | null;
  readonly status: "uploading" | "ready" | "failed";
  readonly attachment?: Attachment;
}

interface StoredFiles {
  readonly at: number;
  readonly attachments: ReadonlyArray<Attachment>;
}

const lists = new Map<string, ReadonlyArray<ComposerFile>>();
const listeners = new Set<() => void>();

const isAttachment = (value: unknown): value is Attachment => {
  if (typeof value !== "object" || value === null) return false;
  const { id, name, mimeType, size } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    typeof name === "string" &&
    typeof mimeType === "string" &&
    typeof size === "number"
  );
};

function readStored(): Record<string, StoredFiles> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (typeof value !== "object" || value === null || Array.isArray(value)) return {};
    const stored: Record<string, StoredFiles> = {};
    for (const [slot, entry] of Object.entries(value)) {
      const { at, attachments } = (entry ?? {}) as { at?: unknown; attachments?: unknown };
      if (!Array.isArray(attachments)) continue;
      stored[slot] = {
        at: typeof at === "number" ? at : 0,
        attachments: attachments.filter(isAttachment),
      };
    }
    return stored;
  } catch {
    return {};
  }
}

function persist(slot: string, files: ReadonlyArray<ComposerFile>): void {
  const stored = readStored();
  const attachments = files.flatMap((file) =>
    file.attachment === undefined ? [] : [file.attachment],
  );
  if (JSON.stringify(stored[slot]?.attachments ?? []) === JSON.stringify(attachments)) return;
  if (attachments.length === 0) delete stored[slot];
  else stored[slot] = { at: Date.now(), attachments };
  const recent = Object.entries(stored)
    .sort(([, a], [, b]) => b.at - a.at)
    .slice(0, MAX_REMEMBERED_DRAFTS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(recent)));
  } catch {
    // 存不下就算了:只是少了"刷新后附件还在"
  }
}

function fromAttachment(attachment: Attachment): ComposerFile {
  return {
    key: crypto.randomUUID(),
    name: attachment.name,
    image: isInlineImage(attachment),
    size: attachment.size,
    preview: null,
    status: "ready",
    attachment,
  };
}

export function updateFiles(
  slot: string,
  change: (files: ReadonlyArray<ComposerFile>) => ReadonlyArray<ComposerFile>,
): void {
  const next = change(readFiles(slot));
  lists.set(slot, next);
  persist(slot, next);
  for (const listener of listeners) listener();
}

export function patchFile(slot: string, key: string, patch: Partial<ComposerFile>): void {
  updateFiles(slot, (files) =>
    files.map((file) => (file.key === key ? { ...file, ...patch } : file)),
  );
}

function loadPreviews(slot: string, files: ReadonlyArray<ComposerFile>): void {
  for (const file of files) {
    if (!file.image || file.attachment === undefined) continue;
    void attachmentDataUrl(file.attachment.id).then((preview) => {
      // 取不到说明服务端已经没有这个附件了:标成失败,让用户删掉重传
      patchFile(slot, file.key, preview === null ? { status: "failed" } : { preview });
    });
  }
}

export function readFiles(slot: string): ReadonlyArray<ComposerFile> {
  let files = lists.get(slot);
  if (files === undefined) {
    files = (readStored()[slot]?.attachments ?? []).map(fromAttachment);
    lists.set(slot, files);
    loadPreviews(slot, files);
  }
  return files;
}

/** 把已经传好的附件放进一份草稿(回退到某条消息时,带上它原来的附件)。 */
export function seedFiles(slot: string, attachments: ReadonlyArray<Attachment>): void {
  const files = attachments.map(fromAttachment);
  updateFiles(slot, () => files);
  loadPreviews(slot, files);
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export function useComposerFiles(slot: string): ReadonlyArray<ComposerFile> {
  return useSyncExternalStore(subscribe, () => readFiles(slot));
}
