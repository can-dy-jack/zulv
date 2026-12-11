import {
  ATTACHMENT_MIME_TYPES,
  MAX_ATTACHMENTS,
  MAX_ATTACHMENT_BYTES,
  type Attachment,
} from "@zulv/contracts";
import { connection } from "../state/runtime.ts";

/** 每块的原始字节数:base64 之后约 700KB,留在服务端 1MB 的单帧上限里。 */
const CHUNK_BYTES = 512 * 1024;

export const ACCEPT_ATTR = ATTACHMENT_MIME_TYPES.join(",");

export type RejectReason = "type" | "size" | "count";

/** 从一批文件里挑出能附上的图片;`room` 是还能再加几张。 */
export function pickImages(
  files: ReadonlyArray<File>,
  room: number,
): { accepted: File[]; rejected: RejectReason | null } {
  const accepted: File[] = [];
  let rejected: RejectReason | null = null;
  for (const file of files) {
    if (!ATTACHMENT_MIME_TYPES.includes(file.type)) rejected ??= "type";
    else if (file.size === 0 || file.size > MAX_ATTACHMENT_BYTES) rejected ??= "size";
    else if (accepted.length >= room) rejected ??= "count";
    else accepted.push(file);
  }
  return { accepted, rejected };
}

export const maxAttachments = (): number => MAX_ATTACHMENTS;

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("Cannot read the file."));
    reader.readAsDataURL(blob);
  });
}

/** 输入框里的缩略图(data URL:页面的 CSP 不放行 blob:)。 */
export const readPreview = readAsDataUrl;

/** 分块上传一张图片,返回服务端记下的附件。 */
export async function uploadImage(file: File): Promise<Attachment> {
  const uploadId = crypto.randomUUID();
  for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
    const end = Math.min(offset + CHUNK_BYTES, file.size);
    const url = await readAsDataUrl(file.slice(offset, end));
    const attachment = await connection.request("uploadAttachment", {
      uploadId,
      name: file.name || "image",
      mimeType: file.type,
      offset,
      data: url.slice(url.indexOf(",") + 1),
      last: end === file.size,
    });
    if (attachment !== null) return attachment;
  }
  throw new Error("The upload did not finish.");
}

const cache = new Map<string, Promise<string | null>>();

/** 取回附件本体的 data URL(时间线里的缩略图用);同一个附件只取一次。 */
export function attachmentDataUrl(attachmentId: string): Promise<string | null> {
  let cached = cache.get(attachmentId);
  if (cached === undefined) {
    cached = connection.request("getAttachment", { attachmentId }).then(
      (result) => result.dataUrl,
      () => {
        cache.delete(attachmentId);
        return null;
      },
    );
    cache.set(attachmentId, cached);
  }
  return cached;
}

/** 把已有的附件重新上传一份(换到别的线程用:附件只能属于一个线程)。原来的取不回就抛错。 */
export async function copyAttachment(attachment: Attachment): Promise<Attachment> {
  const url = await attachmentDataUrl(attachment.id);
  if (url === null) throw new Error(`The image is gone: ${attachment.name}`);
  const binary = atob(url.slice(url.indexOf(",") + 1));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return uploadImage(new File([bytes], attachment.name, { type: attachment.mimeType }));
}
