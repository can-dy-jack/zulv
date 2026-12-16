import { isValidBranchName, type BranchList, type ManagedWorktree } from "@zulv/contracts";
import { Folder, FolderGit2, GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { connection } from "../state/runtime.ts";
import { Select } from "../ui/Select.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import styles from "./WorkspaceBar.module.css";

/** 项目当前是分离 HEAD(没有分支可选)时,"基于"下拉里代表"当前 HEAD"的值。 */
export const HEAD_VALUE = "__head__";

/** 新线程的工作区:直接在项目目录、新开 worktree、接着用已有的 worktree。 */
export type WorkspaceMode = "local" | "worktree" | "existing";

interface WorkspaceBarProps {
  readonly projectId: string;
  /** 能不能在项目目录和 worktree 之间选(只有 Git 项目、且有写权限);不能选就不显示这条。 */
  readonly canChoose: boolean;
  readonly mode: WorkspaceMode;
  readonly onMode: (mode: WorkspaceMode) => void;
  /** 能接着用的 worktree;为空就不提供"已有 worktree"。 */
  readonly existing: ReadonlyArray<ManagedWorktree>;
  /** 选中的已有 worktree 的路径。 */
  readonly reusePath: string;
  readonly onReusePath: (path: string) => void;
  /** 选中的基准分支;空串是还没选(列表读回来后自动选项目当前的分支)。 */
  readonly baseBranch: string;
  readonly onBaseBranch: (name: string) => void;
  readonly branchName: string;
  readonly onBranchName: (name: string) => void;
  /** 并行试几个方案(1 = 只开一个)。 */
  readonly parallel: number;
  readonly onParallel: (count: number) => void;
}

const ICON = { size: 13, strokeWidth: 1.75, "aria-hidden": true } as const;

/**
 * 新线程输入框下面的工作区条:在项目目录里直接做,还是开独立 worktree(基于哪个分支切出来、
 * 也是之后合并回去的目标,新分支叫什么,并行试几个方案),或者接着用一个已有的 worktree。
 * 切换只改页面里的状态,不会重建页面、不丢草稿。
 */
export function WorkspaceBar({
  projectId,
  canChoose,
  mode,
  onMode,
  existing,
  reusePath,
  onReusePath,
  baseBranch,
  onBaseBranch,
  branchName,
  onBranchName,
  parallel,
  onParallel,
}: WorkspaceBarProps) {
  const { t } = useTranslation();
  const [list, setList] = useState<BranchList | null>(null);
  const worktree = mode !== "local";
  useEffect(() => {
    setList(null);
    if (!canChoose || !worktree) return;
    let live = true;
    connection.request("listBranches", { projectId }).then(
      (next) => {
        if (!live) return;
        setList(next);
        onBaseBranch(next.current ?? HEAD_VALUE);
      },
      () => {},
    );
    return () => {
      live = false;
    };
    // 换项目、或第一次切到 worktree 才读;onBaseBranch 每次渲染都是新函数,不进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, canChoose, worktree]);

  if (!canChoose) return null;
  const invalid = mode === "worktree" && branchName !== "" && !isValidBranchName(branchName);
  const branchOptions = [
    ...(list?.current === null ? [{ value: HEAD_VALUE, label: t("worktreeOptions.head") }] : []),
    ...(list?.branches ?? []).map((branch) => ({
      value: branch.name,
      label:
        branch.name === list?.current
          ? t("worktreeOptions.current", { name: branch.name })
          : branch.name,
    })),
  ];
  const selected = existing.find((item) => item.path === reusePath);
  const existingLabel = (item: ManagedWorktree) =>
    [
      item.branch,
      item.inUse ? t("worktreeOptions.existingInUse") : t("worktreeOptions.existingKept"),
      ...(item.changedFiles > 0
        ? [t("worktreeOptions.existingChanges", { files: item.changedFiles })]
        : []),
    ].join(" · ");
  const baseSelect = (label: string) =>
    list !== null &&
    baseBranch !== "" && (
      <Select label={label} value={baseBranch} options={branchOptions} onChange={onBaseBranch} />
    );
  return (
    <div className={styles.root} data-workspace-bar>
      <SegmentedControl
        label={t("worktreeOptions.workspace")}
        value={mode}
        onChange={onMode}
        options={[
          {
            value: "local",
            label: (
              <span className={styles.mode}>
                <Folder {...ICON} />
                {t("newThreadDialog.modeLocal")}
              </span>
            ),
          },
          {
            value: "worktree",
            label: (
              <span className={styles.mode}>
                <GitBranch {...ICON} />
                {t("newThreadDialog.modeWorktree")}
              </span>
            ),
          },
          ...(existing.length === 0
            ? []
            : [
                {
                  value: "existing" as const,
                  label: (
                    <span className={styles.mode}>
                      <FolderGit2 {...ICON} />
                      {t("worktreeOptions.modeExisting")}
                    </span>
                  ),
                },
              ]),
        ]}
      />
      {mode === "worktree" && (
        <>
          <span className={styles.label}>{t("worktreeOptions.base")}</span>
          {baseSelect(t("worktreeOptions.base"))}
          <input
            className={styles.input}
            value={branchName}
            placeholder={t("worktreeOptions.branchPlaceholder")}
            aria-label={t("worktreeOptions.branch")}
            aria-invalid={invalid || undefined}
            onChange={(event) => onBranchName(event.target.value.trim())}
          />
          <Select
            label={t("worktreeOptions.parallel")}
            value={String(parallel)}
            options={[1, 2, 3, 4].map((count) => ({
              value: String(count),
              label:
                count === 1
                  ? t("worktreeOptions.parallelOne")
                  : t("worktreeOptions.parallelMany", { count }),
            }))}
            onChange={(value) => onParallel(Number(value))}
          />
          {invalid && <span className={styles.error}>{t("worktreeOptions.invalid")}</span>}
        </>
      )}
      {mode === "existing" && (
        <>
          <Select
            label={t("worktreeOptions.existing")}
            value={reusePath}
            options={existing.map((item) => ({ value: item.path, label: existingLabel(item) }))}
            onChange={onReusePath}
          />
          <span className={styles.label}>{t("worktreeOptions.mergeInto")}</span>
          {baseSelect(t("worktreeOptions.mergeInto"))}
          {selected?.inUse === true && (
            <span className={styles.note}>{t("worktreeOptions.existingShared")}</span>
          )}
        </>
      )}
    </div>
  );
}
