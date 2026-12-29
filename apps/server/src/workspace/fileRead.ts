import { sniffImageType, type TurnItem, type WorkspaceFile } from "@zulv/contracts";
import { open, realpath, stat, type FileHandle } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { RpcError } from "../errors.ts";
import { sniffVideoType } from "./mediaPreview.ts";

/** 一次最多读这么多(1 MiB);更大的只给开头,标成 truncated。 */
export const MAX_READ_BYTES = 1024 * 1024;
/** 开头这么多字节里有 NUL 就当二进制,不给内容。 */
const BINARY_SNIFF_BYTES = 8000;

/** 预览的图片最大这么大;更大的不给内容。 */
export const MAX_PREVIEW_IMAGE_BYTES = 10 * 1024 * 1024;

/** 对话里(用户自己发的不算)有没有写过这个路径:原样的,或者链接里 URL 编码过的。 */
export function mentionsPath(items: ReadonlyArray<TurnItem>, path: string): boolean {
  const wanted = path.replaceAll("\\", "/");
  return items.some((item) => {
    if (item.type === "user_message") return false;
    const text = `${item.text}\n${item.proposedPlan ?? ""}`.replaceAll("\\", "/");
    return (
      text.includes(wanted) ||
      text.replace(/(%[0-9A-Fa-f]{2})+/g, (encoded) => safeDecode(encoded)).includes(wanted)
    );
  });
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 读工作目录里的一个文件给右侧面板看:`path` 相对 `base`(也可以是 `base` 里的绝对路径),
 * 解开符号链接后必须还在 `base` 里面,否则拒绝(不能借它读工作目录外的文件)。
 * 唯一的例外是图片和视频:绝对路径且 `allowedOutside` 认可(对话里出现过)的,工作目录外也给,
 * 按文件头认是不是图片 / 视频,不看扩展名。视频不读内容,交给 `videoUrl` 换一个能分段取的地址。
 */
export async function readWorkspaceFile(
  base: string,
  path: string,
  allowedOutside?: (path: string) => boolean,
  videoUrl?: (real: string, mimeType: string) => string,
): Promise<WorkspaceFile> {
  const root = await realpath(base);
  const requested = path.replaceAll("\\", "/");
  let real: string;
  try {
    real = await realpath(isAbsolute(requested) ? requested : resolve(root, requested));
  } catch {
    throw new RpcError("not_found", "File not found.");
  }
  const outsideError = () => new RpcError("invalid", "The file is outside the workspace.");
  const inside = real.startsWith(root + sep);
  if (!inside && !(isAbsolute(requested) && allowedOutside?.(requested) === true))
    throw outsideError();
  const info = await stat(real);
  if (!info.isFile()) throw new RpcError("invalid", "Not a file.");
  const file = {
    path: (inside ? relative(root, real) : real).split(sep).join("/"),
    size: info.size,
  };
  const handle = await open(real, "r");
  try {
    const head = await readHead(handle, Math.min(info.size, BINARY_SNIFF_BYTES));
    const mimeType = sniffImageType(head);
    if (mimeType !== null) {
      const tooLarge = info.size > MAX_PREVIEW_IMAGE_BYTES;
      return {
        ...file,
        content: "",
        truncated: tooLarge,
        binary: true,
        ...(tooLarge
          ? {}
          : {
              image: {
                mimeType,
                data: (await readHead(handle, info.size)).toString("base64"),
              },
            }),
      };
    }
    const videoType = videoUrl === undefined ? null : sniffVideoType(head);
    if (videoType !== null)
      return {
        ...file,
        content: "",
        truncated: false,
        binary: true,
        video: { mimeType: videoType, url: videoUrl!(real, videoType) },
      };
    if (!inside) throw outsideError();
    const binary = head.includes(0);
    const buffer = binary ? head : await readHead(handle, Math.min(info.size, MAX_READ_BYTES));
    return {
      ...file,
      content: binary ? "" : buffer.toString("utf8"),
      truncated: info.size > MAX_READ_BYTES,
      binary,
    };
  } finally {
    await handle.close();
  }
}

/** 从头读 `length` 个字节。 */
async function readHead(handle: FileHandle, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  await handle.read(buffer, 0, length, 0);
  return buffer;
}
