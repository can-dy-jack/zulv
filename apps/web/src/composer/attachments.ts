import {
  IMAGE_MIME_TYPES,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
  type Attachment,
} from "@zulv/contracts";
import { connection } from "../state/runtime.ts";

/** 每块的原始字节数:base64 之后约 700KB,留在服务端 1MB 的单帧上限里。 */
const CHUNK_BYTES = 512 * 1024;

export type RejectReason = "imageSize" | "fileSize" | "count" | "imageCount" | "blocked";

/** 当图片发的文件(整张随 prompt 发);其它都当文件(只给 agent 路径)。 */
export const isImageFile = (file: File): boolean => IMAGE_MIME_TYPES.includes(file.type);

/**
 * 从一批文件里挑出能附上的:`room` 是还能再加几个,`imageRoom` 是其中还能再加几张图片;
 * `imagesBlocked` 是当前模型不收图片(图片都拒掉,文件照收)。
 */
export function pickFiles(
  files: ReadonlyArray<File>,
  { room, imageRoom, imagesBlocked }: { room: number; imageRoom: number; imagesBlocked: boolean },
): { accepted: File[]; rejected: RejectReason | null } {
  const accepted: File[] = [];
  let rejected: RejectReason | null = null;
  let images = 0;
  for (const file of files) {
    const image = isImageFile(file);
    if (image && imagesBlocked) rejected ??= "blocked";
    else if (file.size === 0 || file.size > (image ? MAX_IMAGE_BYTES : MAX_FILE_BYTES))
      rejected ??= image ? "imageSize" : "fileSize";
    else if (accepted.length >= room) rejected ??= "count";
    else if (image && images >= imageRoom) rejected ??= "imageCount";
    else {
      accepted.push(file);
      if (image) images++;
    }
  }
  return { accepted, rejected };
}

/** 附件大小的简短写法(1 位小数;不到 1 KB 写字节数)。 */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, "")} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, "")} MB`;
}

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

/** 分块上传一个附件(图片或文件),返回服务端记下的附件。 */
export async function uploadFile(file: File): Promise<Attachment> {
  const uploadId = crypto.randomUUID();
  for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
    const end = Math.min(offset + CHUNK_BYTES, file.size);
    const url = await readAsDataUrl(file.slice(offset, end));
    const attachment = await connection.request("uploadAttachment", {
      uploadId,
      name: file.name || (isImageFile(file) ? "image" : "file"),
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

/** 取回图片附件本体的 data URL(时间线里的缩略图用);同一个附件只取一次。文件类附件取回来是 null。 */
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

/** 在服务端把已有的附件复制一份(换到别的线程用:附件只能属于一个线程)。原来的没了就抛错。 */
export async function copyAttachment(attachment: Attachment): Promise<Attachment> {
  const copy = await connection.request("cloneAttachment", { attachmentId: attachment.id });
  if (copy === null) throw new Error(`The attachment is gone: ${attachment.name}`);
  return copy;
}
