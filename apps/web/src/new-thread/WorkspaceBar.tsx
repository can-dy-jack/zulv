import { isValidBranchName, type ManagedWorktree } from "@zulv/contracts";
import { ChevronDown, FolderGit2, GitBranch, SlidersHorizontal } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { PickerList } from "../ui/PickerList.tsx";
import { Popover } from "../ui/Popover.tsx";
import type { useProjectBranches } from "./useProjectBranches.ts";
import type { useReusableWorktrees } from "./useReusableWorktrees.ts";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./WorkspaceBar.module.css";

/** 项目当前是分离 HEAD(没有分支可选)时,"基于"下拉里代表"当前 HEAD"的值。 */
export const HEAD_VALUE = "__head__";

/** 新线程的工作区:直接在项目目录、新开 worktree、接着用已有的 worktree。 */
export type WorkspaceMode = "local" | "worktree" | "existing";

interface WorkspaceBarProps {
  /** 能不能在项目目录和 worktree 之间选(只有 Git 项目、且有写权限);不能选就不显示这条。 */
  readonly canChoose: boolean;
  readonly mode: WorkspaceMode;
  readonly onMode: (mode: WorkspaceMode) => void;
  /** 能接着用的 worktree;为空就只有"新建 worktree"。 */
  readonly existing: ReturnType<typeof useReusableWorktrees>;
  readonly onOpen: () => void;
  readonly inherited: boolean;
  /** 项目目录的分支:项目目录模式显示和切换当前分支,worktree 模式选基准分支。 */
  readonly branches: ReturnType<typeof useProjectBranches>;
  /** 选中的已有 worktree 的路径。 */
  readonly reusePath: string;
  readonly onReusePath: (path: string) => void;
  /** 生效的基准分支(没选过就是项目当前的分支);空串是列表还没读回来。 */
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
 * 新线程输入框下面的工作区条。最右边是 worktree 开关:关着就在项目目录里做,左边是项目当前的分支(可以当场切换);
 * 打开后左边换成 worktree 的选项:新建一个(基于哪个分支切出来、也是之后合并回去的目标,新分支叫什么,
 * 并行试几个方案),或者接着用一个已有的 worktree。切换只改页面里的状态,不会重建页面、不丢草稿。
 */
export function WorkspaceBar({
  canChoose,
  mode,
  onMode,
  existing,
  onOpen,
  inherited,
  branches,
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
  const [popup, setPopup] = useState<"workspace" | "branch" | "base" | "options" | null>(null);
  const { list, failed } = branches;

  if (!canChoose) return null;
  const worktree = mode !== "local";
  const currentBranch = list === null ? null : (list.current ?? t("worktreeOptions.head"));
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
  const selected =
    mode === "existing" ? existing.items.find((item) => item.path === reusePath) : undefined;
  const existingLabel = (item: ManagedWorktree) =>
    [
      item.inUse ? t("worktreeOptions.existingInUse") : t("worktreeOptions.existingKept"),
      ...(item.changedFiles > 0
        ? [t("worktreeOptions.existingChanges", { files: item.changedFiles })]
        : []),
    ].join(" · ");
  const fresh = t("worktreeOptions.new");
  const workspace =
    mode === "existing" ? (selected?.branch ?? t("worktreeOptions.modeExisting")) : fresh;
  const choose = (next: WorkspaceMode, path?: string) => {
    if (path !== undefined) onReusePath(path);
    onMode(next);
    setPopup(null);
  };
  const label = t(mode === "worktree" ? "worktreeOptions.base" : "worktreeOptions.mergeInto");
  const base = baseBranch === HEAD_VALUE ? t("worktreeOptions.head") : baseBranch;
  return (
    <div className={styles.root} data-workspace-bar>
      {worktree && (
        <Popover
          open={popup === "workspace"}
          onOpenChange={(open) => {
            if (open) {
              onOpen();
              existing.reload();
            }
            setPopup(open ? "workspace" : null);
          }}
          trigger={
            <button
              type="button"
              className={styles.trigger}
              title={selected?.path ?? workspace}
              aria-label={`${t("worktreeOptions.workspace")}: ${workspace}`}
            >
              <FolderGit2 {...ICON} />
              <span>{workspace}</span>
              <ChevronDown {...ICON} />
            </button>
          }
        >
          <PickerList
            placeholder={t("worktreeOptions.search")}
            emptyText={t("worktreeOptions.empty")}
            items={[
              {
                id: "new",
                label: fresh,
                icon: <FolderGit2 {...ICON} />,
                selected: mode === "worktree",
                onSelect: () => choose("worktree"),
              },
              ...existing.items.map((item) => ({
                id: item.path,
                label: item.branch,
                icon: <GitBranch {...ICON} />,
                selected: item.path === selected?.path,
                detail: existingLabel(item),
                onSelect: () => choose("existing", item.path),
              })),
            ]}
          />
          {existing.loading && <div className={styles.feedback}>{t("common.loading")}</div>}
          {existing.error && (
            <div className={styles.feedback}>
              {existing.error} <button onClick={existing.reload}>{t("common.retry")}</button>
            </div>
          )}
        </Popover>
      )}
      {mode === "local" &&
        (failed && list === null ? (
          <button type="button" className={styles.trigger} onClick={branches.reload}>
            {t("worktreeOptions.currentBranch")} · {t("common.retry")}
          </button>
        ) : (
          <Popover
            open={popup === "branch"}
            onOpenChange={(open) => {
              if (open) branches.reload();
              setPopup(open ? "branch" : null);
            }}
            trigger={
              <button
                type="button"
                className={styles.trigger}
                title={currentBranch ?? undefined}
                aria-label={`${t("worktreeOptions.currentBranch")}: ${currentBranch ?? t("common.loading")}`}
                disabled={list === null || branches.switching}
              >
                <GitBranch {...ICON} />
                <span>
                  {branches.switching
                    ? t("worktreeOptions.switching")
                    : (currentBranch ?? t("common.loading"))}
                </span>
                <ChevronDown {...ICON} />
              </button>
            }
          >
            <PickerList
              placeholder={t("worktreeOptions.search")}
              emptyText={t("worktreeOptions.empty")}
              items={(list?.branches ?? []).map((branch) => ({
                id: `${branch.kind}:${branch.name}`,
                label: branch.name,
                selected: branch.name === list?.current,
                ...(branch.kind === "remote" ? { detail: t("branchMenu.remote") } : {}),
                onSelect: () => {
                  setPopup(null);
                  if (branch.name !== list?.current) branches.switchTo(branch.name);
                },
              }))}
            />
          </Popover>
        ))}
      {(mode === "worktree" || selected) &&
        (failed && list === null && !inherited ? (
          <button className={styles.trigger} onClick={branches.reload}>
            {label} · {t("common.retry")}
          </button>
        ) : (
          <Popover
            open={popup === "base"}
            onOpenChange={(open) => setPopup(open ? "base" : null)}
            trigger={
              <button
                type="button"
                className={styles.trigger}
                title={`${label} ${base}`}
                disabled={inherited || !list}
              >
                <GitBranch {...ICON} />
                {label}
                <span>{base || t("common.loading")}</span>
                {!inherited && <ChevronDown {...ICON} />}
              </button>
            }
          >
            <PickerList
              placeholder={t("worktreeOptions.search")}
              emptyText={t("worktreeOptions.empty")}
              items={branchOptions.map((option) => ({
                id: option.value,
                label: option.label,
                selected: option.value === baseBranch,
                onSelect: () => {
                  onBaseBranch(option.value);
                  setPopup(null);
                },
              }))}
            />
          </Popover>
        ))}
      {mode === "worktree" && (
        <Popover
          open={popup === "options"}
          onOpenChange={(open) => setPopup(open ? "options" : null)}
          align="end"
          trigger={
            <button
              className={styles.trigger}
              type="button"
              title={t("worktreeOptions.options")}
              aria-label={t("worktreeOptions.options")}
            >
              <SlidersHorizontal {...ICON} />
              {branchName && <span>{branchName}</span>}
              {parallel > 1 && `×${parallel}`}
            </button>
          }
        >
          <div className={styles.options}>
            {t("worktreeOptions.branch")}
            <input
              className={styles.input}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && !invalid) {
                  event.preventDefault();
                  setPopup(null);
                }
              }}
              value={branchName}
              placeholder={t("worktreeOptions.branchPlaceholder")}
              aria-label={t("worktreeOptions.branch")}
              aria-invalid={invalid || undefined}
              onChange={(event) => onBranchName(event.target.value.trim())}
            />
            {invalid && <span className={styles.error}>{t("worktreeOptions.invalid")}</span>}
            {t("worktreeOptions.parallel")}
            <SegmentedControl
              label={t("worktreeOptions.parallel")}
              value={String(parallel)}
              options={[1, 2, 3, 4].map((count) => ({
                value: String(count),
                label: String(count),
              }))}
              onChange={(value) => onParallel(Number(value))}
            />
          </div>
        </Popover>
      )}
      <label className={styles.toggle} title={t("worktreeOptions.toggleHint")}>
        {t("worktreeOptions.toggle")}
        <Switch
          size="sm"
          checked={worktree}
          onCheckedChange={(on) => onMode(on ? "worktree" : "local")}
          aria-label={t("worktreeOptions.toggle")}
        />
      </label>
      {mode === "local" && branches.switchError !== null && (
        <span role="alert" className={styles.switchError}>
          {branches.switchError}
        </span>
      )}
      {invalid && popup !== "options" && (
        <span role="alert" className={styles.error}>
          {t("worktreeOptions.invalid")}
        </span>
      )}
      {mode === "existing" && !selected && (
        <span role="status" className={styles.note}>
          {existing.loading
            ? t("common.loading")
            : (existing.error ?? t("worktreeOptions.missing"))}
        </span>
      )}
      {selected?.inUse === true && (
        <span className={styles.note}>{t("worktreeOptions.existingShared")}</span>
      )}
    </div>
  );
}
