import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ATTACHMENT_MIME_TYPES, MAX_ATTACHMENT_BYTES, type Attachment } from "@zulv/contracts";
import { nowIso, type Db } from "../persistence/db.ts";

// 附件(图片)的存储:本体在 `<root>/<id>`,元数据在 attachments 表。上传是分块的(WebSocket 单帧上限 1MB),
// 块在内存里拼起来,最后一块到了才校验类型和大小、落盘。第一次随消息发出时才记下属于哪个线程;
// 一直没被用上的(上传了又放弃)过一天就清掉。

const MAX_PENDING_UPLOADS = 16;
const PENDING_TTL_MS = 10 * 60 * 1000;
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 120;
/** agent 回传的图片上限(比用户上传的宽松:生成的图常常更大)。 */
const MAX_GENERATED_BYTES = 20 * 1024 * 1024;
const UPLOAD_ID = /^[\w-]{1,64}$/;

/** 按文件头判断是不是声明的图片类型(不信客户端说的 mimeType)。 */
export function sniffImageType(bytes: Uint8Array): string | null {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

const cleanName = (name: string): string => {
  const printable = [...basename(name.replace(/\\/g, "/"))]
    .filter((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)
    .join("")
    .trim();
  return printable.slice(0, MAX_NAME_LENGTH) || "image";
};

interface Pending {
  readonly name: string;
  readonly mimeType: string;
  readonly chunks: Buffer[];
  size: number;
  touchedAt: number;
}

interface Row {
  id: string;
  name: string;
  mime_type: string;
  size: number;
  thread_id: string | null;
}

const toAttachment = (row: Row): Attachment => ({
  id: row.id,
  name: row.name,
  mimeType: row.mime_type,
  size: row.size,
});

export interface UploadChunk {
  readonly uploadId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly offset: number;
  /** base64 */
  readonly data: string;
  readonly last: boolean;
}

export function createAttachmentStore({
  db,
  root,
  now = Date.now,
}: {
  readonly db: Db;
  readonly root: string;
  readonly now?: () => number;
}) {
  const pending = new Map<string, Pending>();
  const pathOf = (id: string): string => join(root, id);

  const dropExpired = () => {
    for (const [key, upload] of pending)
      if (now() - upload.touchedAt > PENDING_TTL_MS) pending.delete(key);
  };

  const rowOf = (id: string): Row | undefined =>
    db
      .prepare("SELECT id, name, mime_type, size, thread_id FROM attachments WHERE id = ?")
      .get(id) as Row | undefined;

  const remove = (ids: ReadonlyArray<string>): void => {
    for (const id of ids) {
      db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
      rmSync(pathOf(id), { force: true });
    }
  };

  const ofThread = (threadId: string): Attachment[] =>
    (
      db
        .prepare("SELECT id, name, mime_type, size, thread_id FROM attachments WHERE thread_id = ?")
        .all(threadId) as unknown as Row[]
    ).map(toAttachment);

  const store = (
    name: string,
    mimeType: string,
    body: Buffer,
    threadId: string | null,
  ): Attachment => {
    const id = randomUUID();
    mkdirSync(root, { recursive: true });
    writeFileSync(pathOf(id), body);
    db.prepare(
      "INSERT INTO attachments (id, name, mime_type, size, created_at, thread_id) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(id, name, mimeType, body.length, nowIso(), threadId);
    return { id, name, mimeType, size: body.length };
  };

  return {
    /**
     * agent 回传的图片(base64):按文件头认类型(不信它声明的),直接记在线程名下。
     * 不是认得的图片、空的或太大就返回 null。
     */
    saveGenerated(threadId: string, data: string): Attachment | null {
      const body = Buffer.from(data, "base64");
      if (body.length === 0 || body.length > MAX_GENERATED_BYTES) return null;
      const mimeType = sniffImageType(body);
      if (mimeType === null) return null;
      return store(
        `image.${mimeType.slice("image/".length).replace("jpeg", "jpg")}`,
        mimeType,
        body,
        threadId,
      );
    },

    /** 收一块;最后一块到了返回 Attachment,否则 null。块不连续、类型或大小不对都抛错并丢掉这次上传。 */
    upload(chunk: UploadChunk): Attachment | null {
      dropExpired();
      if (!UPLOAD_ID.test(chunk.uploadId)) throw new Error("Invalid upload.");
      let upload = pending.get(chunk.uploadId);
      try {
        if (upload === undefined) {
          if (chunk.offset !== 0) throw new Error("The upload must start at offset 0.");
          if (!ATTACHMENT_MIME_TYPES.includes(chunk.mimeType))
            throw new Error("Only PNG, JPEG, GIF and WebP images can be attached.");
          if (pending.size >= MAX_PENDING_UPLOADS) throw new Error("Too many uploads at once.");
          upload = {
            name: cleanName(chunk.name),
            mimeType: chunk.mimeType,
            chunks: [],
            size: 0,
            touchedAt: now(),
          };
          pending.set(chunk.uploadId, upload);
        }
        if (chunk.offset !== upload.size) throw new Error("The upload chunks are out of order.");
        const bytes = Buffer.from(chunk.data, "base64");
        upload.size += bytes.length;
        if (upload.size > MAX_ATTACHMENT_BYTES) throw new Error("The image is too large.");
        upload.chunks.push(bytes);
        upload.touchedAt = now();
        if (!chunk.last) return null;

        const body = Buffer.concat(upload.chunks);
        if (body.length === 0) throw new Error("The image is empty.");
        if (sniffImageType(body) !== upload.mimeType)
          throw new Error("The file is not the image type it claims to be.");
        const saved = store(upload.name, upload.mimeType, body, null);
        pending.delete(chunk.uploadId);
        return saved;
      } catch (error) {
        pending.delete(chunk.uploadId);
        throw error;
      }
    },

    get(id: string): Attachment | null {
      const row = rowOf(id);
      return row === undefined ? null : toAttachment(row);
    },

    /** 随消息发出前的核对:都存在,且没被别的线程用过;返回服务端自己记的元数据(不信客户端传来的)。 */
    resolve(
      ids: ReadonlyArray<string>,
      threadId: string,
    ): { attachments: Attachment[] } | { error: string } {
      const attachments: Attachment[] = [];
      for (const id of new Set(ids)) {
        const row = rowOf(id);
        if (row === undefined || !existsSync(pathOf(id))) return { error: "Unknown attachment." };
        if (row.thread_id !== null && row.thread_id !== threadId)
          return { error: "The attachment belongs to another thread." };
        attachments.push(toAttachment(row));
      }
      return { attachments };
    },

    read(id: string): { attachment: Attachment; bytes: Buffer } | null {
      const row = rowOf(id);
      if (row === undefined) return null;
      try {
        return { attachment: toAttachment(row), bytes: readFileSync(pathOf(id)) };
      } catch {
        return null;
      }
    },

    /**
     * 分支线程:把 `pairs` 里旧 id 的附件各复制一份(新 id、记在 `threadId` 名下)。旧的不存在就跳过。
     * 复制而不是共用,源线程删除时清掉的是它自己的那份。
     */
    cloneTo(pairs: ReadonlyArray<readonly [string, string]>, threadId: string): void {
      for (const [from, to] of pairs) {
        const row = rowOf(from);
        if (row === undefined || !existsSync(pathOf(from))) continue;
        mkdirSync(root, { recursive: true });
        copyFileSync(pathOf(from), pathOf(to));
        db.prepare(
          "INSERT OR IGNORE INTO attachments (id, name, mime_type, size, created_at, thread_id) VALUES (?, ?, ?, ?, ?, ?)",
        ).run(to, row.name, row.mime_type, row.size, nowIso(), threadId);
      }
    },

    ofThread,
    remove,

    removeThread(threadId: string): void {
      remove(ofThread(threadId).map((attachment) => attachment.id));
    },

    /** 上传了却一直没被消息用上的(放弃发送):超过一天就清掉。 */
    sweepOrphans(): void {
      const cutoff = new Date(now() - ORPHAN_AGE_MS).toISOString();
      const rows = db
        .prepare("SELECT id FROM attachments WHERE thread_id IS NULL AND created_at < ?")
        .all(cutoff) as { id: string }[];
      remove(rows.map((row) => row.id));
    },
  };
}

export type AttachmentStore = ReturnType<typeof createAttachmentStore>;
