import type { WorktreeSetupSnapshot } from "@zulv/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { connection } from "../state/runtime.ts";

/** 成功后的卡片多留几秒,让用户看到"已就绪"再消失。 */
const DONE_LINGER_MS = 3000;

/**
 * worktree 线程的创建进度:有回合在跑(或还在创建)时每秒读一次,其余时候只在进入线程和回合结束时读一次。
 * 返回要显示的快照:创建中的、失败的(留着直到重试或关掉),顺利完成的只在亲眼看到它在跑之后多留几秒。
 */
export function useWorktreeSetup(
  threadId: string,
  hasWorktree: boolean,
  runActive: boolean,
): {
  readonly snapshot: WorktreeSetupSnapshot | null;
  readonly refresh: () => void;
  readonly dismiss: () => void;
} {
  const [snapshot, setSnapshot] = useState<WorktreeSetupSnapshot | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [lingering, setLingering] = useState(true);
  const sawRunning = useRef(false);
  const generation = useRef(0);

  const refresh = useCallback(() => {
    if (!hasWorktree) return;
    const mine = generation.current;
    connection.request("getWorktreeSetup", { threadId }).then(
      (next) => {
        if (mine !== generation.current) return;
        if (next?.phase === "running") {
          sawRunning.current = true;
          setLingering(true);
        }
        setSnapshot(next);
      },
      () => {},
    );
  }, [threadId, hasWorktree]);

  // 换线程:清掉上一个线程的状态
  useEffect(() => {
    generation.current += 1;
    sawRunning.current = false;
    setSnapshot(null);
    setDismissed(null);
    setLingering(true);
  }, [threadId]);

  const running = snapshot?.phase === "running";
  useEffect(() => {
    refresh();
    if (!hasWorktree || (!runActive && !running)) return;
    const timer = setInterval(refresh, 1000);
    return () => clearInterval(timer);
  }, [refresh, hasWorktree, runActive, running]);

  // 顺利完成(没有失败的阶段)的快照过几秒收起
  const clean =
    snapshot?.phase === "done" && !snapshot.stages.some((stage) => stage.status === "failed");
  useEffect(() => {
    if (!clean) return;
    const timer = setTimeout(() => setLingering(false), DONE_LINGER_MS);
    return () => clearTimeout(timer);
  }, [clean, snapshot?.startedAt]);

  const visible =
    snapshot !== null &&
    dismissed !== snapshot.startedAt &&
    (!clean || (sawRunning.current && lingering));
  return {
    snapshot: visible ? snapshot : null,
    refresh,
    dismiss: () => snapshot !== null && setDismissed(snapshot.startedAt),
  };
}
