import { createBus } from "./bus.ts";
import { createCheckpointService } from "./checkpoint.ts";
import { openDatabase } from "./db.ts";
import { createExecutors, createFailureHandler, type CheckpointService } from "./executors.ts";
import { pruneEvents } from "./eventLog.ts";
import { reconcileAfterRestart } from "./outbox.ts";
import type { ProviderAdapter } from "@zulv/provider-core/server/adapter";
import { createIngestor } from "./provider/ingestor.ts";
import { createSessions } from "./provider/sessions.ts";
import { listActiveRuns } from "./projection.ts";
import { createSink } from "./sink.ts";
import { startWorker } from "./worker.ts";

export interface CoreOptions {
  readonly dbPath: string;
  readonly adapter: ProviderAdapter;
  readonly checkpoints?: CheckpointService;
  readonly flushMs?: number;
  readonly interruptWatchdogMs?: number;
  readonly retryBaseMs?: number;
  readonly diffLimitBytes?: number;
  /** 事件表保留的序号窗口;更早的事件被裁剪(投影才是事实来源)。 */
  readonly keepEvents?: number;
}

export const RESTART_MESSAGE = "服务端重启,本次运行已中断,agent 的会话上下文已重置。";

/** 组装服务端主链路(不含 WebSocket)。启动时先对账,再起 worker。 */
export function startCore(options: CoreOptions) {
  const db = openDatabase(options.dbPath);
  const bus = createBus();
  const sink = createSink(db, bus);
  const ingestor = createIngestor({
    db,
    sink,
    ...(options.flushMs === undefined ? {} : { flushMs: options.flushMs }),
  });
  const sessions = createSessions({
    adapter: options.adapter,
    ingestor,
    ...(options.interruptWatchdogMs === undefined
      ? {}
      : { interruptWatchdogMs: options.interruptWatchdogMs }),
  });

  // 启动对账:依赖已死子进程的副作用作废,可重做的放回队列,没结束的 run 明确标成已中断。
  reconcileAfterRestart(db);
  for (const run of listActiveRuns(db))
    ingestor.finishRun(run.threadId, run.id, "interrupted", RESTART_MESSAGE);
  pruneEvents(db, options.keepEvents ?? 5000);

  const checkpoints = createCheckpointService({
    db,
    sink,
    ...(options.diffLimitBytes === undefined ? {} : { diffLimitBytes: options.diffLimitBytes }),
  });
  const executors = createExecutors({
    db,
    sink,
    sessions,
    ingestor,
    checkpoints: options.checkpoints ?? checkpoints,
  });
  const worker = startWorker(db, bus, executors, {
    onPermanentFailure: createFailureHandler(ingestor),
    ...(options.retryBaseMs === undefined ? {} : { retryBaseMs: options.retryBaseMs }),
  });
  worker.wake();

  let closed = false;
  return {
    db,
    bus,
    sink,
    capabilities: options.adapter.capabilities,
    ingestor,
    sessions,
    worker,
    checkpoints,
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      await sessions.closeAll();
      await worker.stop();
      ingestor.dispose();
      db.close();
    },
  };
}

export type Core = ReturnType<typeof startCore>;
