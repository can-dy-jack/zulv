import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  constants,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  IMAGE_MIME_TYPES,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  isInlineImage,
  type Attachment,
} from "@zulv/contracts";
import { nowIso, type Db } from "../persistence/db.ts";

// 附件的存储:图片本体在 `<root>/<id>`,其它文件在 `<root>/<id>/<文件名>`(保留扩展名,agent 靠它认类型),
// 元数据在 attachments 表。上传是分块的(WebSocket 单帧上限 1MB),块边收边追加到 `<root>/.partial/<uploadId>`,
// 最后一块到了才校验、挪到正式位置。第一次随消息发出时才记下属于哪个线程;一直没被用上的(上传了又放弃)过一天就清掉。

const MAX_PENDING_UPLOADS = 16;
const PENDING_TTL_MS = 10 * 60 * 1000;
const ORPHAN_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_NAME_LENGTH = 120;
/** 文件名落盘时的字节上限(文件系统一般是 255 字节,中文名很容易超)。 */
const MAX_NAME_BYTES = 200;
/** agent 回传的图片上限(比用户上传的宽松:生成的图常常更大)。 */
const MAX_GENERATED_BYTES = 20 * 1024 * 1024;
const UPLOAD_ID = /^[\w-]{1,64}$/;
const MIME_TYPE = /^[\w.+-]{1,64}\/[\w.+-]{1,128}$/;
const PARTIAL_DIR = ".partial";
/** 文件头最多看几个字节(`sniffImageType` 用到的最远位置)。 */
const HEAD_BYTES = 16;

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

/** 截到 `MAX_NAME_BYTES` 字节以内,尽量保住扩展名。 */
const fitBytes = (name: string): string => {
  if (Buffer.byteLength(name) <= MAX_NAME_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
  const stem = Buffer.from(name.slice(0, name.length - ext.length))
    .subarray(0, MAX_NAME_BYTES - Buffer.byteLength(ext))
    .toString("utf8")
    // 截在多字节字符中间时末尾会多出替换字符
    .replace(/\uFFFD+$/, "");
  return stem + ext;
};

/** 文件名只留最后一段、去掉控制字符,Windows 不认的字符换成 `_`(文件类附件拿它当磁盘上的文件名)。 */
const cleanName = (name: string, fallback: string): string => {
  const printable = [...basename(name.replace(/\\/g, "/"))]
    .filter((char) => char.charCodeAt(0) > 31 && char.charCodeAt(0) !== 127)
    .join("")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/[. ]+$/, "")
    .trim()
    .slice(0, MAX_NAME_LENGTH);
  return printable === "" || printable === "." || printable === ".."
    ? fallback
    : fitBytes(printable);
};

const formatSize = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** 文件类附件写进 prompt 的那一段(跟在用户消息后面);没有文件就原样返回。 */
export function withAttachedFiles(
  text: string,
  files: ReadonlyArray<{ readonly path: string; readonly attachment: Attachment }>,
): string {
  if (files.length === 0) return text;
  const lines = files.map(
    ({ path, attachment }) => `- ${path} (${attachment.mimeType}, ${formatSize(attachment.size)})`,
  );
  return `${text}\n\nAttached files (read them with your tools):\n${lines.join("\n")}`;
}

interface Pending {
  readonly name: string;
  readonly mimeType: string;
  readonly path: string;
  head: Buffer;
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
  const partialRoot = join(root, PARTIAL_DIR);
  const dirOf = (id: string): string => join(root, id);
  /** 本体的位置:图片是 `<root>/<id>`,文件是 `<root>/<id>/<文件名>`。 */
  const pathOf = (attachment: Pick<Attachment, "id" | "name" | "mimeType">): string =>
    isInlineImage(attachment) ? dirOf(attachment.id) : join(dirOf(attachment.id), attachment.name);

  const drop = (uploadId: string) => {
    const upload = pending.get(uploadId);
    if (upload === undefined) return;
    pending.delete(uploadId);
    rmSync(upload.path, { force: true });
  };

  const dropExpired = () => {
    for (const [key, upload] of pending) if (now() - upload.touchedAt > PENDING_TTL_MS) drop(key);
  };

  const rowOf = (id: string): Row | undefined =>
    db
      .prepare("SELECT id, name, mime_type, size, thread_id FROM attachments WHERE id = ?")
      .get(id) as Row | undefined;

  const remove = (ids: ReadonlyArray<string>): void => {
    for (const id of ids) {
      db.prepare("DELETE FROM attachments WHERE id = ?").run(id);
      rmSync(dirOf(id), { recursive: true, force: true });
    }
  };

  const ofThread = (threadId: string): Attachment[] =>
    (
      db
        .prepare("SELECT id, name, mime_type, size, thread_id FROM attachments WHERE thread_id = ?")
        .all(threadId) as unknown as Row[]
    ).map(toAttachment);

  const insert = (attachment: Attachment, threadId: string | null): void => {
    db.prepare(
      "INSERT INTO attachments (id, name, mime_type, size, created_at, thread_id) VALUES (?, ?, ?, ?, ?, ?)",
    ).run(attachment.id, attachment.name, attachment.mimeType, attachment.size, nowIso(), threadId);
  };

  /** 把 `from` 的本体复制成 `to`(能写时复制就不占双份空间)。 */
  const copyBody = (from: Attachment, to: Attachment): void => {
    mkdirSync(isInlineImage(to) ? root : dirOf(to.id), { recursive: true });
    copyFileSync(pathOf(from), pathOf(to), constants.COPYFILE_FICLONE);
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
      const attachment: Attachment = {
        id: randomUUID(),
        name: `image.${mimeType.slice("image/".length).replace("jpeg", "jpg")}`,
        mimeType,
        size: body.length,
      };
      mkdirSync(root, { recursive: true });
      writeFileSync(pathOf(attachment), body);
      insert(attachment, threadId);
      return attachment;
    },

    /**
     * 收一块;最后一块到了返回 Attachment,否则 null。块不连续、大小不对、自称图片却不是都抛错并丢掉这次上传。
     * 声明成 `IMAGE_MIME_TYPES` 的按图片收(校验文件头、限 `MAX_IMAGE_BYTES`),其它都按文件收。
     */
    upload(chunk: UploadChunk): Attachment | null {
      dropExpired();
      if (!UPLOAD_ID.test(chunk.uploadId)) throw new Error("Invalid upload.");
      let upload = pending.get(chunk.uploadId);
      try {
        if (upload === undefined) {
          if (chunk.offset !== 0) throw new Error("The upload must start at offset 0.");
          if (pending.size >= MAX_PENDING_UPLOADS) throw new Error("Too many uploads at once.");
          const declared = chunk.mimeType.toLowerCase();
          const image = IMAGE_MIME_TYPES.includes(declared);
          mkdirSync(partialRoot, { recursive: true });
          upload = {
            name: cleanName(chunk.name, image ? "image" : "file"),
            mimeType: image || MIME_TYPE.test(declared) ? declared : "application/octet-stream",
            path: join(partialRoot, chunk.uploadId),
            head: Buffer.alloc(0),
            size: 0,
            touchedAt: now(),
          };
          writeFileSync(upload.path, "");
          pending.set(chunk.uploadId, upload);
        }
        if (chunk.offset !== upload.size) throw new Error("The upload chunks are out of order.");
        const bytes = Buffer.from(chunk.data, "base64");
        const image = isInlineImage(upload);
        upload.size += bytes.length;
        if (upload.size > (image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES))
          throw new Error(image ? "The image is too large." : "The file is too large.");
        if (upload.head.length < HEAD_BYTES)
          upload.head = Buffer.concat([upload.head, bytes]).subarray(0, HEAD_BYTES);
        appendFileSync(upload.path, bytes);
        upload.touchedAt = now();
        if (!chunk.last) return null;

        if (upload.size === 0) throw new Error("The file is empty.");
        if (image && sniffImageType(upload.head) !== upload.mimeType)
          throw new Error("The file is not the image type it claims to be.");
        const attachment: Attachment = {
          id: randomUUID(),
          name: upload.name,
          mimeType: upload.mimeType,
          size: upload.size,
        };
        mkdirSync(image ? root : dirOf(attachment.id), { recursive: true });
        renameSync(upload.path, pathOf(attachment));
        pending.delete(chunk.uploadId);
        insert(attachment, null);
        return attachment;
      } catch (error) {
        drop(chunk.uploadId);
        throw error;
      }
    },

    get(id: string): Attachment | null {
      const row = rowOf(id);
      return row === undefined ? null : toAttachment(row);
    },

    /** 文件本体的绝对路径(写进 prompt 给 agent 读);不存在是 null。 */
    pathOf(attachment: Attachment): string | null {
      const path = pathOf(attachment);
      return existsSync(path) ? path : null;
    },

    /** 随消息发出前的核对:都存在,且没被别的线程用过;返回服务端自己记的元数据(不信客户端传来的)。 */
    resolve(
      ids: ReadonlyArray<string>,
      threadId: string,
    ): { attachments: Attachment[] } | { error: string } {
      const attachments: Attachment[] = [];
      for (const id of new Set(ids)) {
        const row = rowOf(id);
        if (row === undefined || !existsSync(pathOf(toAttachment(row))))
          return { error: "Unknown attachment." };
        if (row.thread_id !== null && row.thread_id !== threadId)
          return { error: "The attachment belongs to another thread." };
        attachments.push(toAttachment(row));
      }
      return { attachments };
    },

    read(id: string): { attachment: Attachment; bytes: Buffer } | null {
      const row = rowOf(id);
      if (row === undefined) return null;
      const attachment = toAttachment(row);
      try {
        return { attachment, bytes: readFileSync(pathOf(attachment)) };
      } catch {
        return null;
      }
    },

    /** 复制一份(新 id、还不属于任何线程),给别的线程发;原来的不存在是 null。 */
    clone(id: string): Attachment | null {
      const row = rowOf(id);
      if (row === undefined) return null;
      const from = toAttachment(row);
      if (!existsSync(pathOf(from))) return null;
      const to: Attachment = { ...from, id: randomUUID() };
      copyBody(from, to);
      insert(to, null);
      return to;
    },

    /**
     * 分支线程:把 `pairs` 里旧 id 的附件各复制一份(新 id、记在 `threadId` 名下)。旧的不存在就跳过。
     * 复制而不是共用,源线程删除时清掉的是它自己的那份。
     */
    cloneTo(pairs: ReadonlyArray<readonly [string, string]>, threadId: string): void {
      for (const [from, to] of pairs) {
        const row = rowOf(from);
        if (row === undefined || rowOf(to) !== undefined) continue;
        const source = toAttachment(row);
        if (!existsSync(pathOf(source))) continue;
        const target: Attachment = { ...source, id: to };
        copyBody(source, target);
        insert(target, threadId);
      }
    },

    ofThread,
    remove,

    removeThread(threadId: string): void {
      remove(ofThread(threadId).map((attachment) => attachment.id));
    },

    /** 上传了却一直没被消息用上的(放弃发送):超过一天就清掉;上次没传完留下的半截也清掉。 */
    sweepOrphans(): void {
      const cutoff = new Date(now() - ORPHAN_AGE_MS).toISOString();
      const rows = db
        .prepare("SELECT id FROM attachments WHERE thread_id IS NULL AND created_at < ?")
        .all(cutoff) as { id: string }[];
      remove(rows.map((row) => row.id));
      if (pending.size === 0) rmSync(partialRoot, { recursive: true, force: true });
    },
  };
}

export type AttachmentStore = ReturnType<typeof createAttachmentStore>;
