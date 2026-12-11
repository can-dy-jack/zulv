// 浏览器不对 WebSocket 做 CORS 限制,任何网页都能连本机端口。
// 握手时校验 Origin,只放行本机指定端口上的页面。
export function allowedOriginsFor(ports: ReadonlyArray<number>): ReadonlySet<string> {
  return new Set(ports.flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]));
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const LOOPBACK_ADDRESSES = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * 网页和服务端在不在同一台电脑上:连接来自回环地址,页面也是本机地址(经反向代理、Tailscale 转进来的
 * 连接虽然也来自回环,但页面地址不是本机)。"在编辑器中打开"只在这时可用。
 */
export function isLocalClient(
  remoteAddress: string | undefined,
  origin: string | undefined,
): boolean {
  if (remoteAddress === undefined || !LOOPBACK_ADDRESSES.has(remoteAddress) || origin === undefined)
    return false;
  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
}

// 缺少 Origin 一律拒绝:浏览器总会带上它,缺失说明不是来自我们的页面。
export function isAllowedOrigin(
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  return origin !== undefined && allowedOrigins.has(origin);
}
