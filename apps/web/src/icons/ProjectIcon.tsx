import { isScratchProject, type Project } from "@zulv/contracts";
import { Folder, MessageSquareDashed } from "lucide-react";
import { useEffect, useState } from "react";
import styles from "./ProjectIcon.module.css";
import { connection } from "../state/runtime.ts";

const icons = new Map<string, Promise<string | null>>();

/** 按项目取图标(服务端在项目目录里找);同一个项目只请求一次,失败(如断线)不缓存,下次再试。 */
function loadProjectIcon(project: Project): Promise<string | null> {
  const key = `${project.id}\0${project.rootPath}\0${project.iconPath ?? ""}`;
  let pending = icons.get(key);
  if (pending === undefined) {
    pending = connection.request("getProjectIcon", { projectId: project.id }).then(
      (result) => result.dataUrl,
      () => {
        icons.delete(key);
        return null;
      },
    );
    icons.set(key, pending);
  }
  return pending;
}

interface ProjectIconProps {
  readonly project: Project;
  readonly size?: number;
}

/** 项目的图标:找到了就显示它,没有(或还在加载)时是文件夹图标。 */
export function ProjectIcon({ project, size = 14 }: ProjectIconProps) {
  const scratch = isScratchProject(project);
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (scratch) return;
    let cancelled = false;
    void loadProjectIcon(project).then((dataUrl) => !cancelled && setSrc(dataUrl));
    return () => {
      cancelled = true;
    };
  }, [project, scratch]);

  const icon = { size, strokeWidth: 1.75, "aria-hidden": true } as const;
  if (scratch) return <MessageSquareDashed {...icon} />;
  if (src === null) return <Folder {...icon} />;
  return (
    <img
      className={styles.image}
      src={src}
      width={size}
      height={size}
      alt=""
      draggable={false}
      onError={() => setSrc(null)}
    />
  );
}
