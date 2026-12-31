/**
 * 服务端请桌面壳做事的消息,走拉起服务端时带的 IPC 通道(页面没有 preload,到不了主进程)。
 * 现在只有一件:清内置浏览器和应用窗口的缓存。
 */
export interface ClearCachesRequest {
  readonly type: "zulv:clear-caches";
  readonly id: string;
}

export interface ClearCachesReply {
  readonly type: "zulv:clear-caches:done";
  readonly id: string;
  /** 没有就是成功。 */
  readonly error?: string;
}

export function isClearCachesRequest(message: unknown): message is ClearCachesRequest {
  const value = message as Partial<ClearCachesRequest> | null;
  return value?.type === "zulv:clear-caches" && typeof value.id === "string";
}

export function isClearCachesReply(message: unknown): message is ClearCachesReply {
  const value = message as Partial<ClearCachesReply> | null;
  return value?.type === "zulv:clear-caches:done" && typeof value.id === "string";
}
