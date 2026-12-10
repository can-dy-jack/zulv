import type { EffectType } from "@zulv/contracts";
import type { Bus } from "./bus.ts";
import type { Db } from "../persistence/db.ts";
import { claimNext, nextAvailableAt, retryLater, settle, type OutboxRow } from "./outbox.ts";

export type Executor = (payload: any, row: OutboxRow) => Promise<void>;
export type Executors = Record<EffectType, Executor>;

export interface WorkerOptions {
  readonly onPermanentFailure?: (row: OutboxRow, error: unknown) => void;
  readonly retryBaseMs?: number;
  readonly maxAttempts?: number;
}

const RETRYABLE: ReadonlyArray<EffectType> = [
  "checkpoint.capture",
  "thread.cleanup",
  "thread.title.generate",
];

/**
 * 认领 outbox 里的副作用并执行。执行器必须"发出去就返回":
 * provider-turn.start 不能等回合结束,否则同线程后面的 interrupt / respond 永远认领不到。
 */
export function startWorker(db: Db, bus: Bus, executors: Executors, options: WorkerOptions = {}) {
  const retryBaseMs = options.retryBaseMs ?? 1000;
  const maxAttempts = options.maxAttempts ?? 3;
  let waiter: (() => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  const inFlight = new Set<Promise<void>>();

  const wake = () => {
    const resume = waiter;
    waiter = null;
    resume?.();
  };

  async function run(row: OutboxRow) {
    try {
      await executors[row.effect_type](JSON.parse(row.payload_json), row);
      settle(db, row.effect_id, "succeeded");
    } catch (error) {
      if (RETRYABLE.includes(row.effect_type) && row.attempt_count < maxAttempts) {
        retryLater(db, row.effect_id, retryBaseMs * 2 ** row.attempt_count, String(error));
      } else {
        settle(db, row.effect_id, "failed", String(error));
        try {
          options.onPermanentFailure?.(row, error);
        } catch (handlerError) {
          console.error("onPermanentFailure failed", handlerError);
        }
      }
    }
    wake(); // 同线程的下一条可能可以认领了
  }

  const offEffects = bus.onEffects(wake);

  const loop = (async () => {
    while (!stopped) {
      const row = claimNext(db);
      if (row === undefined) {
        const next = nextAvailableAt(db);
        if (next !== null) {
          timer = setTimeout(wake, Math.max(0, Date.parse(next) - Date.now()));
          timer.unref();
        }
        await new Promise<void>((resolve) => (waiter = resolve));
        if (timer !== null) clearTimeout(timer);
        timer = null;
        continue;
      }
      const task = run(row).finally(() => inFlight.delete(task));
      inFlight.add(task);
    }
  })();

  return {
    wake,
    /** 停止认领,并等已在执行的副作用结束。 */
    async stop() {
      stopped = true;
      offEffects();
      wake();
      await loop;
      await Promise.allSettled(inFlight);
    },
  };
}

export type Worker = ReturnType<typeof startWorker>;
