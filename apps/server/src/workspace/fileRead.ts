import type { WorkspaceFile } from "@zulv/contracts";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { RpcError } from "../errors.ts";

/** 一次最多读这么多(1 MiB);更大的只给开头,标成 truncated。 */
export const MAX_READ_BYTES = 1024 * 1024;
/** 开头这么多字节里有 NUL 就当二进制,不给内容。 */
const BINARY_SNIFF_BYTES = 8000;

/**
 * 读工作目录里的一个文件给右侧面板看:`path` 相对 `base`(也可以是 `base` 里的绝对路径),
 * 解开符号链接后必须还在 `base` 里面,否则拒绝(不能借它读工作目录外的文件)。
 */
export async function readWorkspaceFile(base: string, path: string): Promise<WorkspaceFile> {
  const root = await realpath(base);
  const requested = path.replaceAll("\\", "/");
  let real: string;
  try {
    real = await realpath(isAbsolute(requested) ? requested : resolve(root, requested));
  } catch {
    throw new RpcError("not_found", "File not found.");
  }
  if (!real.startsWith(root + sep))
    throw new RpcError("invalid", "The file is outside the workspace.");
  const info = await stat(real);
  if (!info.isFile()) throw new RpcError("invalid", "Not a file.");
  const length = Math.min(info.size, MAX_READ_BYTES);
  const buffer = Buffer.alloc(length);
  const handle = await open(real, "r");
  try {
    await handle.read(buffer, 0, length, 0);
  } finally {
    await handle.close();
  }
  const binary = buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0);
  return {
    path: relative(root, real).split(sep).join("/"),
    content: binary ? "" : buffer.toString("utf8"),
    size: info.size,
    truncated: info.size > MAX_READ_BYTES,
    binary,
  };
}
