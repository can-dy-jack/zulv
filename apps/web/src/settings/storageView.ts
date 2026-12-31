import type { StorageCategory } from "@zulv/contracts";
import { formatBytes } from "./InstallProgress.tsx";

const GB = 1024 * 1024 * 1024;

export const formatSize = (bytes: number): string =>
  bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : formatBytes(bytes);

/** 占用条上每一段的宽度(百分比);没读出大小的类别不画。颜色按顺序取图表色板。 */
export function storageSegments(
  categories: ReadonlyArray<StorageCategory>,
  total: number,
): { readonly id: StorageCategory["id"]; readonly percent: number; readonly color: string }[] {
  return categories.map((category, index) => ({
    id: category.id,
    percent: total <= 0 ? 0 : ((category.bytes ?? 0) / total) * 100,
    color: `var(--chart-${(index % 10) + 1})`,
  }));
}

/** 所有能一键清出来的字节数。 */
export const cleanableBytes = (categories: ReadonlyArray<StorageCategory>): number =>
  categories.reduce((total, category) => total + (category.cleanup?.bytes ?? 0), 0);
