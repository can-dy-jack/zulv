import { CHANNEL_PROFILES, type Channel } from "./channel.ts";
import { messages } from "./i18n.ts";

/**
 * 桌面版服务端的固定端口。网页的 localStorage 按来源(含端口)隔离:端口每次都变,
 * 主题等偏好和配对会话就会在下次启动时丢掉。所以桌面版用固定端口,并且和命令行默认的 27182 错开,
 * 两者可以同时运行。dev 渠道另用一个端口(见 channel.ts),和打包版也能同时运行。
 */
export const DEFAULT_DESKTOP_PORT = CHANNEL_PROFILES.prod.port;

export function desktopPort(env: NodeJS.ProcessEnv, channel: Channel = "prod"): number {
  const raw = env.ZULV_DESKTOP_PORT;
  if (raw === undefined || raw === "") return CHANNEL_PROFILES[channel].port;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(messages().invalidPort(raw));
  return port;
}

/** 服务端因端口被占用而退出时,给出能直接照做的提示。 */
export function portInUseHint(message: string, port: number): string | null {
  return /already in use/.test(message) ? messages().portInUse(port) : null;
}
