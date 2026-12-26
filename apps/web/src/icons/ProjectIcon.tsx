import { isScratchProject, type Project } from "@zulv/contracts";
import { MessageSquareDashed } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { projectMonogram } from "./projectMonogram.ts";
import styles from "./ProjectIcon.module.css";
import { connection } from "../state/runtime.ts";

const pendingIcons = new Map<string, Promise<string | null>>();
/** 已解析结果的同步缓存:重新挂载(如切换线程、打开项目选择器)时直接命中,不闪一帧兜底徽章。 */
const resolvedIcons = new Map<string, string | null>();

const iconCacheKey = (project: Project): string =>
  `${project.id}\0${project.rootPath}\0${project.iconPath ?? ""}`;

/** 按项目取图标(服务端在项目目录里找);同一个项目只请求一次,失败(如断线)不缓存,下次再试。 */
export function loadProjectIcon(project: Project): Promise<string | null> {
  const key = iconCacheKey(project);
  if (resolvedIcons.has(key)) {
    return Promise.resolve(resolvedIcons.get(key) ?? null);
  }
  let pending = pendingIcons.get(key);
  if (pending === undefined) {
    pending = connection.request("getProjectIcon", { projectId: project.id }).then(
      (result) => {
        resolvedIcons.set(key, result.dataUrl);
        pendingIcons.delete(key);
        return result.dataUrl;
      },
      () => {
        pendingIcons.delete(key);
        return null;
      },
    );
    pendingIcons.set(key, pending);
  }
  return pending;
}

interface ProjectIconProps {
  readonly project: Project;
  readonly size?: number;
}

/** 项目的图标:找到了就显示它,没有时是柔底深字的单字徽章("无项目"用虚线气泡)。 */
export function ProjectIcon({ project, size = 14 }: ProjectIconProps) {
  const scratch = isScratchProject(project);
  const key = scratch ? "" : iconCacheKey(project);
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly src: string | null }>(
    () => ({
      key,
      src: scratch ? null : (resolvedIcons.get(key) ?? null),
    }),
  );

  useEffect(() => {
    if (scratch || resolvedIcons.has(key)) return;
    let cancelled = false;
    void loadProjectIcon(project).then((dataUrl) => {
      if (!cancelled) setLoaded({ key, src: dataUrl });
    });
    return () => {
      cancelled = true;
    };
  }, [key, project, scratch]);

  if (scratch) return <MessageSquareDashed size={size} strokeWidth={1.75} aria-hidden />;

  const src = loaded.key === key ? loaded.src : (resolvedIcons.get(key) ?? null);
  if (src !== null) {
    return (
      <img
        className={styles.image}
        src={src}
        width={size}
        height={size}
        alt=""
        draggable={false}
        onError={() => {
          resolvedIcons.set(key, null);
          setLoaded({ key, src: null });
        }}
      />
    );
  }

  const { char, toneVar } = projectMonogram(project);
  return (
    <span
      className={styles.monogram}
      style={
        {
          "--icon-size": `${size}px`,
          "--badge-tone": `var(${toneVar})`,
        } as CSSProperties
      }
      aria-hidden
    >
      {char}
    </span>
  );
}
