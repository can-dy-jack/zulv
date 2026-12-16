import { isValidBranchName, type BranchList } from "@zulv/contracts";
import { GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { connection } from "../state/runtime.ts";
import { Select } from "../ui/Select.tsx";
import styles from "./WorktreeOptions.module.css";

/** 项目当前是分离 HEAD(没有分支可选)时,"基于"下拉里代表"当前 HEAD"的值。 */
export const HEAD_VALUE = "__head__";

interface WorktreeOptionsProps {
  readonly projectId: string;
  /** 选中的基准分支;空串是还没选(列表读回来后自动选项目当前的分支)。 */
  readonly baseBranch: string;
  readonly onBaseBranch: (name: string) => void;
  readonly branchName: string;
  readonly onBranchName: (name: string) => void;
  /** 并行试几个方案(1 = 只开一个)。 */
  readonly parallel: number;
  readonly onParallel: (count: number) => void;
}

/** 新建 worktree 线程时:基于哪个分支切出来(也是之后合并回去的目标),以及新分支叫什么。 */
export function WorktreeOptions({
  projectId,
  baseBranch,
  onBaseBranch,
  branchName,
  onBranchName,
  parallel,
  onParallel,
}: WorktreeOptionsProps) {
  const { t } = useTranslation();
  const [list, setList] = useState<BranchList | null>(null);
  useEffect(() => {
    setList(null);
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
    // 换项目才重读;onBaseBranch 每次渲染都是新函数,不进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const invalid = branchName !== "" && !isValidBranchName(branchName);
  const options = [
    ...(list?.current === null ? [{ value: HEAD_VALUE, label: t("worktreeOptions.head") }] : []),
    ...(list?.branches ?? []).map((branch) => ({
      value: branch.name,
      label:
        branch.name === list?.current
          ? t("worktreeOptions.current", { name: branch.name })
          : branch.name,
    })),
  ];
  return (
    <div className={styles.root} data-worktree-options>
      <GitBranch size={13} strokeWidth={1.75} aria-hidden />
      <span className={styles.label}>{t("worktreeOptions.base")}</span>
      {list !== null && baseBranch !== "" && (
        <Select
          label={t("worktreeOptions.base")}
          value={baseBranch}
          options={options}
          onChange={onBaseBranch}
        />
      )}
      <span className={styles.label}>{t("worktreeOptions.branch")}</span>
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
    </div>
  );
}
