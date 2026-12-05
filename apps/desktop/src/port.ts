/**
 * 桌面版服务端的固定端口。网页的 localStorage 按来源(含端口)隔离:端口每次都变,
 * 主题等偏好和配对会话就会在下次启动时丢掉。所以桌面版用固定端口,并且和命令行默认的 27182 错开,
 * 两者可以同时运行。
 */
export const DEFAULT_DESKTOP_PORT = 27183;

export function desktopPort(env: NodeJS.ProcessEnv): number {
  const raw = env.ZULV_DESKTOP_PORT;
  if (raw === undefined || raw === "") return DEFAULT_DESKTOP_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`ZULV_DESKTOP_PORT 不是有效的端口:${raw}`);
  return port;
}

/** 服务端因端口被占用而退出时,给出能直接照做的提示。 */
export function portInUseHint(message: string, port: number): string | null {
  return /already in use/.test(message)
    ? `端口 ${port} 被占用了(可能是另一个 zulv,或别的程序)。\n关掉占用它的程序,或设置环境变量 ZULV_DESKTOP_PORT 换一个端口后再启动。`
    : null;
}
