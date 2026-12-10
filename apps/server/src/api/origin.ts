// 浏览器不对 WebSocket 做 CORS 限制,任何网页都能连本机端口。
// 握手时校验 Origin,只放行本机指定端口上的页面。
export function allowedOriginsFor(ports: ReadonlyArray<number>): ReadonlySet<string> {
  return new Set(ports.flatMap((port) => [`http://localhost:${port}`, `http://127.0.0.1:${port}`]));
}

// 缺少 Origin 一律拒绝:浏览器总会带上它,缺失说明不是来自我们的页面。
export function isAllowedOrigin(
  origin: string | undefined,
  allowedOrigins: ReadonlySet<string>,
): boolean {
  return origin !== undefined && allowedOrigins.has(origin);
}
