import type { GitStatus, PullRequestInfo } from "@zulv/contracts";

export interface SyncPlan {
  readonly fetch: boolean;
  /** 落后的提交数(>0 才能拉取)。 */
  readonly pull: number | null;
  /** push:有没推的提交;publish:分支还没有 upstream。 */
  readonly push: { readonly kind: "push" | "publish"; readonly ahead: number } | null;
}

/** 顶部同步条上哪些按钮可用:没有远端或 HEAD 分离时什么都没有。 */
export function syncPlan(status: GitStatus): SyncPlan {
  if (status.remote === null || status.branch === null)
    return { fetch: status.remote !== null, pull: null, push: null };
  const hasUpstream = status.upstream !== null;
  return {
    fetch: true,
    pull: hasUpstream && (status.behind ?? 0) > 0 ? (status.behind ?? 0) : null,
    push: !hasUpstream
      ? { kind: "publish", ahead: status.baseAhead ?? 0 }
      : (status.ahead ?? 0) > 0
        ? { kind: "push", ahead: status.ahead ?? 0 }
        : null,
  };
}

/** PR 的检查项汇总成一个状态:有失败 > 还在跑 > 全部通过;没有检查项是 null。 */
export function checksVerdict(
  checks: PullRequestInfo["checks"],
): "failing" | "pending" | "passing" | null {
  if (checks === null) return null;
  if (checks.failing > 0) return "failing";
  return checks.pending > 0 ? "pending" : "passing";
}
