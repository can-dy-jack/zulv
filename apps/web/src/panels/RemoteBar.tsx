import type { GitStatus, PullRequestState } from "@zulv/contracts";
import {
  ArrowDownToLine,
  ArrowUpFromLine,
  ChevronDown,
  CloudDownload,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Switch } from "../ui/Switch.tsx";
import { BranchMenu } from "./BranchMenu.tsx";
import { checksVerdict, syncPlan } from "./remoteSync.ts";
import styles from "./RemoteBar.module.css";

interface RemoteBarProps {
  readonly threadId: string;
  readonly status: GitStatus;
  readonly refresh: () => void;
  readonly canWrite: boolean;
  /** 给了项目 id 就能点分支名换分支(本地线程;worktree 线程不给)。 */
  readonly branchMenuProject?: string | undefined;
}

const openExternal = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/** 当前分支的 PR 状态(用服务端的 `gh`,会联网):打开面板、分支或 upstream 变了、做完动作后各读一次。 */
function usePullRequest(threadId: string, enabled: boolean, key: string) {
  const [state, setState] = useState<PullRequestState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    connection.request("getPullRequest", { threadId }).then(
      (next) => {
        if (!live) return;
        setState(next);
        setError(null);
      },
      (reason: unknown) => live && setError(errorText(reason)),
    );
    return () => {
      live = false;
    };
  }, [threadId, enabled, key, version]);
  return { state, error, reload: useCallback(() => setVersion((n) => n + 1), []) };
}

function PullRequestDialog({
  threadId,
  base: initialBase,
  open,
  onOpenChange,
  onCreated,
}: {
  readonly threadId: string;
  readonly base: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (url: string) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [base, setBase] = useState(initialBase);
  const [draft, setDraft] = useState(false);
  const [pending, setPending] = useState<"generate" | "create" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (open) setBase(initialBase);
  }, [open, initialBase]);

  const generate = async () => {
    setPending("generate");
    setError(null);
    try {
      const text = await connection.request("generatePullRequestText", { threadId, base });
      setTitle(text.title);
      setBody(text.body);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(null);
    }
  };
  const create = async () => {
    setPending("create");
    setError(null);
    try {
      const result = await connection.request("createPullRequest", {
        threadId,
        title,
        body,
        base,
        draft,
      });
      setTitle("");
      setBody("");
      onCreated(result.url);
      onOpenChange(false);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(null);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("gitPanel.pr.createTitle")}
      description={t("gitPanel.pr.createHint")}
      variant="wide"
    >
      <div className={styles.dialog}>
        <label className={styles.field}>
          <span>{t("gitPanel.pr.base")}</span>
          <input value={base} onChange={(event) => setBase(event.target.value.trim())} />
        </label>
        <label className={styles.field}>
          <span className={styles.fieldHead}>
            {t("gitPanel.pr.title")}
            <Button
              size="xs"
              variant="ghost"
              disabled={pending !== null || base === ""}
              onClick={() => void generate()}
            >
              <Sparkles size={13} strokeWidth={1.75} aria-hidden />
              {pending === "generate" ? t("gitPanel.generating") : t("gitPanel.pr.generate")}
            </Button>
          </span>
          <input value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className={styles.field}>
          <span>{t("gitPanel.pr.body")}</span>
          <textarea rows={8} value={body} onChange={(event) => setBody(event.target.value)} />
        </label>
        <label className={styles.inline}>
          <Switch
            size="sm"
            checked={draft}
            onCheckedChange={setDraft}
            aria-label={t("gitPanel.pr.draft")}
          />
          <span>{t("gitPanel.pr.draft")}</span>
        </label>
        {error !== null && <div className="form-error">{error}</div>}
        <div className="delete-actions">
          <Button
            variant="primary"
            disabled={pending !== null || title.trim() === "" || base === ""}
            onClick={() => void create()}
          >
            {pending === "create" ? t("gitPanel.pr.creating") : t("gitPanel.pr.create")}
          </Button>
          <Button onClick={() => onOpenChange(false)}>{t("common.cancel")}</Button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * 源代码管理顶部:当前分支、领先落后,拉取 / 推送 / 抓取按钮,以及这个分支的 PR(已有就显示状态,
 * 没有就能创建)。联网的动作都在服务端那台电脑上用它已有的凭据做,从不强推。
 */
export function RemoteBar({
  threadId,
  status,
  refresh,
  canWrite,
  branchMenuProject,
}: RemoteBarProps) {
  const { t } = useTranslation();
  const plan = syncPlan(status);
  const [pending, setPending] = useState<"fetch" | "pull" | "push" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState(false);
  const prEnabled = canWrite && status.remote !== null && status.branch !== null;
  const pr = usePullRequest(
    threadId,
    prEnabled,
    `${status.branch}|${status.upstream}|${status.ahead}`,
  );

  if (status.branch === null && status.remote === null) return null;

  const sync = async (action: "fetch" | "pull" | "push") => {
    setPending(action);
    setError(null);
    try {
      await connection.request("gitSync", { threadId, action });
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setPending(null);
      refresh();
      pr.reload();
    }
  };

  const info = pr.state?.pr ?? null;
  const verdict = info === null ? null : checksVerdict(info.checks);
  return (
    <div className={styles.root} data-git-remote>
      <div className={styles.line}>
        <span className={styles.branch}>
          {canWrite && branchMenuProject !== undefined && status.operation === null ? (
            <BranchMenu
              threadId={threadId}
              projectId={branchMenuProject}
              current={status.branch}
              onChanged={refresh}
              onError={setError}
              trigger={
                <button
                  type="button"
                  className={styles.branchButton}
                  title={t("branchMenu.switch")}
                >
                  <GitBranch size={12} strokeWidth={1.75} aria-hidden />
                  {status.branch ?? `HEAD ${status.head ?? ""}`}
                  <ChevronDown size={12} strokeWidth={1.75} aria-hidden />
                </button>
              }
            />
          ) : (
            (status.branch ?? `HEAD ${status.head ?? ""}`)
          )}
          {status.remote === null ? (
            <span className={styles.muted}>{t("gitPanel.noRemote")}</span>
          ) : status.upstream === null ? (
            <span className={styles.muted}>{t("gitPanel.notPublished")}</span>
          ) : (
            <span className={styles.muted}>
              {status.ahead ? `↑${status.ahead}` : ""} {status.behind ? `↓${status.behind}` : ""}
            </span>
          )}
        </span>
        {canWrite && (
          <span className={styles.buttons}>
            {plan.pull !== null && (
              <Button
                size="xs"
                variant="outline"
                disabled={pending !== null}
                onClick={() => void sync("pull")}
              >
                <ArrowDownToLine size={13} strokeWidth={1.75} aria-hidden />
                {pending === "pull"
                  ? t("gitPanel.syncing")
                  : t("gitPanel.pull", { count: plan.pull })}
              </Button>
            )}
            {plan.push !== null && (
              <Button
                size="xs"
                variant="outline"
                disabled={pending !== null}
                onClick={() => void sync("push")}
              >
                <ArrowUpFromLine size={13} strokeWidth={1.75} aria-hidden />
                {pending === "push"
                  ? t("gitPanel.syncing")
                  : plan.push.kind === "publish"
                    ? t("gitPanel.publish")
                    : t("gitPanel.push", { count: plan.push.ahead })}
              </Button>
            )}
            {plan.fetch && (
              <Button
                size="xs"
                variant="ghost"
                icon
                aria-label={t("gitPanel.fetch")}
                title={t("gitPanel.fetch")}
                disabled={pending !== null}
                onClick={() => void sync("fetch")}
              >
                <CloudDownload size={14} strokeWidth={1.75} aria-hidden />
              </Button>
            )}
          </span>
        )}
      </div>
      {error !== null && <div className="form-error">{error}</div>}
      {prEnabled && pr.state !== null && (
        <div className={styles.pr}>
          {pr.state.gh === "ready" && info !== null && (
            <button
              type="button"
              className={styles.prLink}
              onClick={() => openExternal(info.url)}
              title={info.url}
              data-pr-state={info.state}
            >
              <GitPullRequest size={13} strokeWidth={1.75} aria-hidden />
              <span className={styles.prTitle}>
                #{info.number} {info.title}
              </span>
              <span className={styles.prState}>
                {info.isDraft && info.state === "OPEN"
                  ? t("gitPanel.pr.draftState")
                  : t(`gitPanel.pr.state.${info.state}`)}
              </span>
              {verdict !== null && (
                <span className={styles.checks} data-verdict={verdict}>
                  {t(`gitPanel.pr.checks.${verdict}`)}
                </span>
              )}
              <ExternalLink size={12} strokeWidth={1.75} aria-hidden />
            </button>
          )}
          {pr.state.gh === "ready" && info === null && status.upstream !== null && (
            <Button size="xs" variant="outline" onClick={() => setDialog(true)}>
              <GitPullRequest size={13} strokeWidth={1.75} aria-hidden />
              {t("gitPanel.pr.create")}
            </Button>
          )}
          {pr.state.gh === "ready" && info === null && status.upstream === null && (
            <span className={styles.muted}>{t("gitPanel.pr.publishFirst")}</span>
          )}
          {pr.state.gh === "missing" && (
            <span className={styles.muted}>{t("gitPanel.pr.ghMissing")}</span>
          )}
          {pr.state.gh === "unauthenticated" && (
            <span className={styles.muted}>{t("gitPanel.pr.ghLogin")}</span>
          )}
        </div>
      )}
      {prEnabled && pr.error !== null && <div className="form-error">{pr.error}</div>}
      <PullRequestDialog
        threadId={threadId}
        base={pr.state?.defaultBase ?? "main"}
        open={dialog}
        onOpenChange={setDialog}
        onCreated={(url) => {
          refresh();
          pr.reload();
          openExternal(url);
        }}
      />
    </div>
  );
}
