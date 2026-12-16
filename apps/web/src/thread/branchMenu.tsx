import { Copy, FileDiff, GitBranch } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import type { MenuItem } from "../ui/Menu.tsx";

/** 分支菜单的动作:顶栏的分支徽标和对话详情卡片的分支行共用。 */
export interface BranchActions {
  /** 打开源代码管理;不给就没有这一项。 */
  readonly onOpenGit?: (() => void) | undefined;
  /** 最近一轮的改动(本地线程);不给就没有这一项。 */
  readonly onOpenChanges?: (() => void) | undefined;
  /** 整分支 diff(worktree 线程)。 */
  readonly onOpenBranchDiff: () => void;
}

/**
 * 分支菜单:源代码管理;本地线程是"查看最近一轮的改动",worktree 线程是整分支 diff 和复制路径;最后是复制分支名。
 */
export function useBranchMenuItems(
  branch: string | null,
  worktree: { readonly path: string } | undefined,
  actions: BranchActions,
): MenuItem[] {
  const { t } = useTranslation();
  if (branch === null) return [];
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  return [
    ...(actions.onOpenGit === undefined
      ? []
      : [
          {
            label: t("thread.header.openGit"),
            icon: <GitBranch size={14} strokeWidth={1.75} aria-hidden />,
            onSelect: actions.onOpenGit,
          },
        ]),
    ...(worktree === undefined
      ? actions.onOpenChanges === undefined
        ? []
        : [
            {
              label: t("thread.header.viewChanges"),
              icon: <FileDiff size={14} strokeWidth={1.75} aria-hidden />,
              onSelect: actions.onOpenChanges,
            },
          ]
      : [
          {
            label: t("thread.header.branchDiff"),
            icon: <FileDiff size={14} strokeWidth={1.75} aria-hidden />,
            onSelect: actions.onOpenBranchDiff,
          },
          {
            label: t("thread.header.copyPath"),
            icon: <Copy size={14} strokeWidth={1.75} aria-hidden />,
            onSelect: () => copy(worktree.path),
          },
        ]),
    {
      label: t("thread.header.copyBranch"),
      icon: <Copy size={14} strokeWidth={1.75} aria-hidden />,
      onSelect: () => copy(branch),
    },
  ];
}
