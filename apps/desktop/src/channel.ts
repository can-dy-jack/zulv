export type Channel = "prod" | "dev";

export interface ChannelProfile {
  /** 应用名:窗口标题、"关于"、日志目录名。 */
  readonly name: string;
  /** `appData` 下的 userData 目录名:数据库、窗口状态、单实例锁都在里面,两个渠道互不相干。 */
  readonly userDataDir: string;
  /** 桌面版服务端的固定端口(`ZULV_DESKTOP_PORT` 优先)。 */
  readonly port: number;
  /** `public/` 下的应用图标和托盘图标。 */
  readonly icon: string;
  readonly trayIcon: string;
}

/**
 * 桌面版分两个渠道:prod 是打包安装的日常版,dev 是从源码跑的开发版。
 * 两个渠道的数据、端口、单实例锁、日志、图标都分开,可以同时运行、互不影响。
 * prod 的 userData 沿用老的 `zulv`,已有的数据不用搬。
 */
export const CHANNEL_PROFILES: Record<Channel, ChannelProfile> = {
  prod: {
    name: "zulv",
    userDataDir: "zulv",
    port: 27183,
    icon: "icon.png",
    trayIcon: "trayTemplate.png",
  },
  dev: {
    name: "zulv Dev",
    userDataDir: "zulv-dev",
    port: 27193,
    icon: "icon-dev.png",
    trayIcon: "trayTemplate-dev.png",
  },
};

/** `ZULV_CHANNEL=prod|dev` 显式指定;没设(或写错)时打包版是 prod、从源码跑是 dev。 */
export function resolveChannel(
  env: Record<string, string | undefined>,
  isPackaged: boolean,
): Channel {
  const raw = env.ZULV_CHANNEL?.trim().toLowerCase();
  if (raw === "prod" || raw === "dev") return raw;
  return isPackaged ? "prod" : "dev";
}
