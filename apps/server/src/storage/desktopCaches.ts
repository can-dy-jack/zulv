import { randomUUID } from "node:crypto";
import { isClearCachesReply, type ClearCachesRequest } from "@zulv/shared/desktopIpc";

/** 清一个很大的缓存在慢盘上可能要很久。 */
const TIMEOUT_MS = 60_000;

export interface IpcPeer {
  send?(message: unknown): unknown;
  on(event: "message", listener: (message: unknown) => void): unknown;
  off(event: "message", listener: (message: unknown) => void): unknown;
}

/** 请拉起服务端的桌面壳清缓存,等它回话。 */
export function requestClearCaches(peer: IpcPeer, timeoutMs = TIMEOUT_MS): Promise<void> {
  const request: ClearCachesRequest = { type: "zulv:clear-caches", id: randomUUID() };
  return new Promise((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(timer);
      peer.off("message", listener);
      if (error === undefined) resolve();
      else reject(error);
    };
    const listener = (message: unknown) => {
      if (!isClearCachesReply(message) || message.id !== request.id) return;
      done(message.error === undefined ? undefined : new Error(message.error));
    };
    const timer = setTimeout(
      () => done(new Error("The desktop app did not answer in time.")),
      timeoutMs,
    );
    peer.on("message", listener);
    peer.send?.(request);
  });
}
