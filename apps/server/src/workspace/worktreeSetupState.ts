import type {
  WorktreeSetupSnapshot,
  WorktreeSetupStage,
  WorktreeSetupStageId,
} from "@zulv/contracts";

/** 成功后的进度留多久(界面据此在对话里短暂显示"已就绪");失败的留到下一次准备开始。 */
const DONE_TTL_MS = 30_000;

const snapshots = new Map<string, WorktreeSetupSnapshot>();
const nowIso = () => new Date().toISOString();

/** worktree 路径对应的创建进度;没有在准备、也没有失败记录就是 null。 */
export const getWorktreeSetup = (path: string): WorktreeSetupSnapshot | null =>
  snapshots.get(path) ?? null;

export interface WorktreeSetupProgress {
  readonly start: (id: WorktreeSetupStageId) => void;
  readonly done: (id: WorktreeSetupStageId) => void;
  readonly skip: (id: WorktreeSetupStageId) => void;
  /** 阶段失败;`output` 是原因或命令输出的末尾。 */
  readonly fail: (id: WorktreeSetupStageId, output: string) => void;
  /** 正在跑的命令的输出末尾。 */
  readonly output: (tail: string) => void;
  /** 全部结束:没有失败的 create 阶段就是 done。 */
  readonly finish: () => void;
}

/** 开始记录一个 worktree 的准备进度(会顶掉它之前的记录)。 */
export function beginWorktreeSetup(
  path: string,
  stageIds: ReadonlyArray<WorktreeSetupStageId>,
): WorktreeSetupProgress {
  let current: WorktreeSetupSnapshot = {
    phase: "running",
    stages: stageIds.map((id) => ({ id, status: "pending" as const })),
    startedAt: nowIso(),
  };
  snapshots.set(path, current);
  const update = (next: WorktreeSetupSnapshot) => {
    current = next;
    snapshots.set(path, next);
  };
  const patch = (id: WorktreeSetupStageId, change: Partial<WorktreeSetupStage>) =>
    update({
      ...current,
      stages: current.stages.map((stage) => (stage.id === id ? { ...stage, ...change } : stage)),
    });
  return {
    start: (id) => patch(id, { status: "running", startedAt: nowIso() }),
    done: (id) => patch(id, { status: "done", endedAt: nowIso() }),
    skip: (id) => patch(id, { status: "skipped" }),
    fail: (id, output) => {
      patch(id, { status: "failed", endedAt: nowIso() });
      update({ ...current, output });
    },
    output: (tail) => update({ ...current, output: tail }),
    finish: () => {
      const createFailed = current.stages.some(
        (stage) => stage.id === "create" && stage.status === "failed",
      );
      const anyFailed = current.stages.some((stage) => stage.status === "failed");
      const { output, ...rest } = current;
      update({
        ...rest,
        phase: createFailed ? "failed" : "done",
        // 有失败的阶段就留着原因;全都顺利时运行中的输出不再有用
        ...(anyFailed && output !== undefined ? { output } : {}),
      });
      // 顺利的记录过一会儿清掉;有失败的留到下一次准备开始,界面上还能重试
      if (!anyFailed) {
        const finished = current;
        setTimeout(() => {
          if (snapshots.get(path) === finished) snapshots.delete(path);
        }, DONE_TTL_MS).unref();
      }
    },
  };
}
