import type { AgentInfo, Project } from "@zulv/contracts";
import { Folder } from "lucide-react";
import { ProjectIcon } from "../icons/ProjectIcon.tsx";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";

/**
 * 用量统计里一个 Provider 或项目的图标。表格和列表用 `MarkIcon`,画布和图表用 `markImages.ts` 画成图片。
 * `project: null` 是未知、已移除或删掉的项目,画一个普通文件夹。
 */
export type UsageMark =
  | {
      readonly kind: "agent";
      readonly agent: Pick<AgentInfo, "id" | "name" | "command"> & { readonly icon?: string };
    }
  | { readonly kind: "project"; readonly project: Project | null };

export function MarkIcon({
  mark,
  size = "sm",
}: {
  readonly mark: UsageMark;
  readonly size?: "xs" | "sm";
}) {
  if (mark.kind === "agent") return <ProviderIcon agent={mark.agent} size={size} />;
  const pixels = size === "xs" ? 12 : 16;
  return mark.project === null ? (
    <Folder size={pixels} style={{ flex: "none" }} aria-hidden />
  ) : (
    <ProjectIcon project={mark.project} size={pixels} />
  );
}
