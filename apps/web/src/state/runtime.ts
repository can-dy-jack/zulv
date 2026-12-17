import { createConnection, type SocketLike } from "@zulv/client-runtime/connection";
import { createShellStore } from "@zulv/client-runtime/shellStore";

const OWNER_KEY = "zulv.token";
const SESSION_KEY = "zulv.session";

/** 地址里的 `#token=`(owner)或 `#pair=`(一次性配对码):读出来,再把它从地址栏清掉。 */
function captureCredentials(): { pairing: string | null } {
  let pairing: string | null = null;
  const token = /[#&]token=([^&]+)/.exec(location.hash)?.[1];
  const pair = /[#&]pair=([^&]+)/.exec(location.hash)?.[1];
  if (token === undefined && pair === undefined) return { pairing };
  if (token !== undefined) sessionStorage.setItem(OWNER_KEY, decodeURIComponent(token));
  if (pair !== undefined) pairing = decodeURIComponent(pair);
  history.replaceState(null, "", location.pathname + location.search);
  return { pairing };
}
let pendingPairing: string | null = null;

// 只连同源的 /ws:开发时由 Vite 代理到 server。不要把服务端地址写进构建产物。
//
// 凭据优先级:刚收到的配对码 > 这个标签页里的 owner token > 之前配对换来的会话(存在 localStorage,
// 所以配对过的设备下次直接能用)。配对码只能用一次,换到会话后就改用会话 token。
export const connection = createConnection({
  createSocket: () =>
    new WebSocket(
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/ws`,
    ) as unknown as SocketLike,
  credential: () => {
    if (pendingPairing !== null) return { pairing: pendingPairing };
    return { token: sessionStorage.getItem(OWNER_KEY) ?? localStorage.getItem(SESSION_KEY) ?? "" };
  },
  onSession: (sessionToken) => {
    pendingPairing = null;
    localStorage.setItem(SESSION_KEY, sessionToken);
  },
});

// 纯逻辑模块在 Node 中也会间接导入这里。只在页面里读取地址并启动连接。
if (typeof window !== "undefined") {
  pendingPairing = captureCredentials().pairing;
  connection.start();
}

export const shell = createShellStore(connection);
