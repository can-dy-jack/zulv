import { useEffect } from "react";
import { useServerInfo } from "../state/hooks.ts";
import styles from "./ChannelMarker.module.css";

const DEV_TITLE = "zulv Dev";
const DEV_FAVICON = "/favicon-dev.png";

/**
 * 开发渠道(服务端 `ServerInfo.channel === "dev"`)的标识:标签页标题、favicon 换成 dev 版,
 * 顶部一条警告色细条加一个 DEV 角标,和日常用的打包版一眼区分。prod 渠道什么都不做。
 * 纯装饰,不挡点击(整层 `pointer-events: none`)。
 */
export function ChannelMarker() {
  const dev = useServerInfo()?.channel === "dev";
  useEffect(() => {
    if (!dev) return;
    const html = document.documentElement;
    html.dataset.channel = "dev";
    const title = document.title;
    document.title = DEV_TITLE;
    const icons = [...document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]')];
    const devIcon = document.createElement("link");
    devIcon.rel = "icon";
    devIcon.type = "image/png";
    devIcon.href = DEV_FAVICON;
    for (const icon of icons) icon.remove();
    document.head.append(devIcon);
    return () => {
      delete html.dataset.channel;
      document.title = title;
      devIcon.remove();
      document.head.append(...icons);
    };
  }, [dev]);
  if (!dev) return null;
  return (
    <div className={styles.root} aria-hidden="true">
      <span className={styles.tag}>DEV</span>
    </div>
  );
}
