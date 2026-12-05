import { createConnection, type SocketLike } from "@zulv/client-runtime/connection";
import { createShellStore } from "@zulv/client-runtime/shellStore";

const TOKEN_KEY = "zulv.token";

// 启动 token 随地址的 #token=… 传来:存进 sessionStorage,再把它从地址栏清掉。
function captureToken(): void {
  const match = /[#&]token=([^&]+)/.exec(location.hash);
  if (match?.[1] === undefined) return;
  sessionStorage.setItem(TOKEN_KEY, decodeURIComponent(match[1]));
  history.replaceState(null, "", location.pathname + location.search);
}
captureToken();

// 只连同源的 /ws:开发时由 Vite 代理到 server。不要把服务端地址写进构建产物。
export const connection = createConnection({
  createSocket: () =>
    new WebSocket(
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
    ) as unknown as SocketLike,
  token: () => sessionStorage.getItem(TOKEN_KEY) ?? "",
});
connection.start();

export const shell = createShellStore(connection);
