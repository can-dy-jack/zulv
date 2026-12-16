import { isValidBranchName, type BranchList } from "@zulv/contracts";
import { GitBranch, Plus, Trash2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { Select } from "../ui/Select.tsx";
import styles from "./RemoteBar.module.css";

const MAX_LOCAL = 50;
const MAX_REMOTE = 30;

interface BranchMenuProps {
  readonly threadId: string;
  readonly projectId: string;
  /** 当前分支(换了就重新读列表)。 */
  readonly current: string | null;
  /** 菜单的触发器(显示分支名的那个按钮)。 */
  readonly trigger: ReactNode;
  readonly onChanged: () => void;
  readonly onError: (message: string | null) => void;
}

function CreateDialog({
  threadId,
  list,
  open,
  onOpenChange,
  onDone,
  onError,
}: {
  readonly threadId: string;
  readonly list: BranchList | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDone: () => void;
  readonly onError: (message: string | null) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [from, setFrom] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = (list?.branches ?? []).map((branch) => ({
    value: branch.name,
    label: branch.name,
  }));
  const base = from !== "" ? from : (list?.current ?? options[0]?.value ?? "");
  const invalid = name !== "" && !isValidBranchName(name);
  const create = async () => {
    setPending(true);
    setError(null);
    try {
      await connection.request("gitSwitchBranch", {
        threadId,
        branch: name,
        create: true,
        ...(base === "" ? {} : { from: base }),
      });
      setName("");
      onOpenChange(false);
      onError(null);
      onDone();
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("branchMenu.createTitle")}
      description={t("branchMenu.createHint")}
    >
      <div className={styles.dialog}>
        <label className={styles.field}>
          <span>{t("branchMenu.name")}</span>
          <input
            autoFocus
            value={name}
            aria-invalid={invalid || undefined}
            onChange={(event) => setName(event.target.value.trim())}
          />
        </label>
        {invalid && <div className="form-error">{t("worktreeOptions.invalid")}</div>}
        {options.length > 0 && (
          <label className={styles.field}>
            <span>{t("branchMenu.from")}</span>
            <Select
              label={t("branchMenu.from")}
              value={base}
              options={options}
              onChange={setFrom}
            />
          </label>
        )}
        {error !== null && <div className="form-error">{error}</div>}
        <div className="delete-actions">
          <Button
            variant="primary"
            disabled={pending || name === "" || invalid}
            onClick={() => void create()}
          >
            {t("branchMenu.create")}
          </Button>
          <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

/** 删除分支的对话框:列出能删的本地分支(不含当前分支);没合并的先提示,确认后才强删,并告诉用户原来的提交好找回。 */
function DeleteDialog({
  threadId,
  list,
  open,
  onOpenChange,
  onDeleted,
}: {
  readonly threadId: string;
  readonly list: BranchList | null;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const [unmerged, setUnmerged] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const branches = (list?.branches ?? []).filter(
    (branch) => branch.kind === "local" && branch.name !== list?.current,
  );
  const remove = async (branch: string, force: boolean) => {
    setPending(branch);
    setError(null);
    setNotice(null);
    try {
      const result = await connection.request("gitDeleteBranch", { threadId, branch, force });
      if (result.notMerged) setUnmerged(branch);
      else {
        setUnmerged(null);
        setNotice(t("branchMenu.deleted", { name: branch, sha: (result.was ?? "").slice(0, 7) }));
        onDeleted();
      }
    } catch (reason) {
      setError(errorText(reason));
      setUnmerged(null);
    } finally {
      setPending(null);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("branchMenu.deleteTitle")}
      description={t("branchMenu.deleteHint")}
    >
      <div className={styles.dialog} data-delete-branches>
        {branches.length === 0 && <div className={styles.muted}>{t("branchMenu.noOthers")}</div>}
        {branches.map((branch) => (
          <div key={branch.name} className={styles.deleteRow}>
            <span className={styles.deleteName}>{branch.name}</span>
            {unmerged === branch.name ? (
              <>
                <span className={styles.warn}>{t("branchMenu.unmerged")}</span>
                <Button
                  size="xs"
                  variant="danger"
                  disabled={pending !== null}
                  onClick={() => void remove(branch.name, true)}
                >
                  {t("branchMenu.forceDelete")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setUnmerged(null)}>
                  {t("common.cancel")}
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="ghost"
                icon
                aria-label={t("branchMenu.delete", { name: branch.name })}
                title={t("branchMenu.delete", { name: branch.name })}
                disabled={pending !== null}
                onClick={() => void remove(branch.name, false)}
              >
                <Trash2 size={13} strokeWidth={1.75} aria-hidden />
              </Button>
            )}
          </div>
        ))}
        {error !== null && <div className="form-error">{error}</div>}
        {notice !== null && <div className={styles.muted}>{notice}</div>}
      </div>
    </Dialog>
  );
}

/** 本地线程的分支菜单:列出本地和远端分支、点一个切过去、新建分支。worktree 线程的分支归 worktree 管,不用它。 */
export function BranchMenu({
  threadId,
  projectId,
  current,
  trigger,
  onChanged,
  onError,
}: BranchMenuProps) {
  const { t } = useTranslation();
  const [list, setList] = useState<BranchList | null>(null);
  const [dialog, setDialog] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let live = true;
    connection.request("listBranches", { projectId }).then(
      (next) => live && setList(next),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [projectId, current, reload]);

  const switchTo = (branch: string) => {
    onError(null);
    connection
      .request("gitSwitchBranch", { threadId, branch, create: false })
      .then(onChanged, (reason: unknown) => {
        onError(errorText(reason));
        onChanged();
      });
  };
  const items: MenuItem[] = [
    ...(list?.branches ?? [])
      .filter((branch) => branch.kind === "local")
      .slice(0, MAX_LOCAL)
      .map((branch) => ({
        label: branch.name,
        icon: <GitBranch size={14} strokeWidth={1.75} aria-hidden />,
        checked: branch.name === current,
        onSelect: () => branch.name !== current && switchTo(branch.name),
      })),
    ...(list?.branches ?? [])
      .filter((branch) => branch.kind === "remote")
      .slice(0, MAX_REMOTE)
      .map((branch, index) => ({
        label: branch.name,
        icon: <GitBranch size={14} strokeWidth={1.75} aria-hidden />,
        description: t("branchMenu.remote"),
        separatorBefore: index === 0,
        onSelect: () => switchTo(branch.name),
      })),
    {
      label: t("branchMenu.new"),
      icon: <Plus size={14} strokeWidth={1.75} aria-hidden />,
      separatorBefore: true,
      onSelect: () => setDialog(true),
    },
    {
      label: t("branchMenu.deleteMenu"),
      icon: <Trash2 size={14} strokeWidth={1.75} aria-hidden />,
      onSelect: () => setDeleting(true),
    },
  ];
  return (
    <>
      <Menu align="start" items={items} trigger={trigger} />
      <DeleteDialog
        threadId={threadId}
        list={list}
        open={deleting}
        onOpenChange={setDeleting}
        onDeleted={() => setReload((n) => n + 1)}
      />
      <CreateDialog
        threadId={threadId}
        list={list}
        open={dialog}
        onOpenChange={setDialog}
        onDone={onChanged}
        onError={onError}
      />
    </>
  );
}
