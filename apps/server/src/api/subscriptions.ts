import type { DomainEventType, ShellStreamItem, ThreadStreamItem } from "@zulv/contracts";
import type { Bus } from "../orchestration/bus.ts";
import type { Db } from "../persistence/db.ts";
import {
  countAllEventsAfter,
  countEventsAfter,
  latestSequence,
  prunedThrough,
  readAllEventsAfter,
  readEventsAfter,
  type StoredEvent,
} from "../orchestration/eventLog.ts";
import { RpcError } from "../errors.ts";
import { loadShell, loadThreadSnapshot } from "../orchestration/projection.ts";
import { listProjects } from "../workspace/projects.ts";

/** 要补发的事件超过这个数就直接发快照。 */
export const MAX_REPLAY_EVENTS = 2000;

const SHELL_EVENT_TYPES: ReadonlyArray<DomainEventType> = [
  "thread.created",
  "thread.deleted",
  "thread.settled",
  "thread.unsettled",
  "thread.pinned",
  "thread.unpinned",
  "thread.modelChanged",
  "thread.thinkingLevelChanged",
  "thread.ultracodeChanged",
  "thread.runtimeModeChanged",
  "thread.planModeChanged",
  "thread.agentChanged",
  "thread.contextWindowChanged",
  "thread.speedChanged",
  "thread.titleChanged",
  "thread.rewound",
  "run.created",
  "run.updated",
];

interface StreamSpec<Item> {
  readonly key: string;
  readonly highWater: number;
  readonly after: number | undefined;
  readonly canReplay: (after: number) => boolean;
  readonly replay: (after: number) => StoredEvent[];
  readonly snapshot: () => Item | null;
  readonly accepts: (stored: StoredEvent) => boolean;
  readonly toItem: (stored: StoredEvent) => Item;
}

/**
 * 先订阅总线、再读库;读库期间到达的实时事件先缓冲,回放/快照发完再放出,按 sequence 去重。
 * 同步函数 + 单线程,所以"订阅"和"读库"之间不会漏事件。
 */
function subscribeStream<Item>(
  bus: Bus,
  send: (item: Item) => void,
  spec: StreamSpec<Item>,
): () => void {
  const buffered: StoredEvent[] = [];
  let live = false;
  let last = 0;
  const push = (stored: StoredEvent) => {
    if (stored.sequence <= last || !spec.accepts(stored)) return;
    last = stored.sequence;
    send(spec.toItem(stored));
  };
  const off = bus.on(spec.key, (stored) => (live ? push(stored) : buffered.push(stored)));

  try {
    const after = spec.after;
    if (after !== undefined && spec.canReplay(after)) {
      last = after;
      for (const stored of spec.replay(after)) push(stored);
    } else {
      const snapshot = spec.snapshot();
      if (snapshot === null) throw new RpcError("not_found", "Unknown thread.");
      last = spec.highWater;
      send(snapshot);
    }
    for (const stored of buffered) push(stored);
    live = true;
  } catch (error) {
    off();
    throw error;
  }
  return off;
}

export function createSubscriptions(db: Db, bus: Bus) {
  // 项目不走事件日志:列表变了就把整份推给所有侧栏订阅
  const shellSenders = new Set<(item: ShellStreamItem) => void>();
  return {
    /** 项目列表变了(添加、改设置、移除):推给所有侧栏订阅。 */
    notifyProjects(): void {
      if (shellSenders.size === 0) return;
      const item: ShellStreamItem = { kind: "projects", projects: listProjects(db) };
      for (const send of shellSenders) send(item);
    },

    subscribeThread(
      send: (item: ThreadStreamItem) => void,
      input: { threadId: string; afterSequence?: number | undefined },
    ): () => void {
      const { threadId } = input;
      const highWater = latestSequence(db, threadId);
      return subscribeStream<ThreadStreamItem>(bus, send, {
        key: threadId,
        highWater,
        after: input.afterSequence,
        // 游标比最高序号大(换过库)、比已裁剪的位置旧、或要补的事件太多:发快照
        canReplay: (after) =>
          after <= highWater &&
          after >= prunedThrough(db) &&
          countEventsAfter(db, threadId, after) <= MAX_REPLAY_EVENTS,
        replay: (after) => readEventsAfter(db, threadId, after),
        // 长对话分页:快照只带最近几轮的条目,更早的给摘要(olderRuns),客户端按需 getThreadItems
        snapshot: () => {
          const snapshot = loadThreadSnapshot(db, threadId);
          return snapshot === null
            ? null
            : { kind: "snapshot", snapshotSequence: highWater, ...snapshot };
        },
        accepts: () => true,
        toItem: (stored) => ({ kind: "event", sequence: stored.sequence, event: stored.event }),
      });
    },

    subscribeShell(
      send: (item: ShellStreamItem) => void,
      input: { afterSequence?: number | undefined },
    ): () => void {
      const highWater = latestSequence(db);
      const off = subscribeStream<ShellStreamItem>(bus, send, {
        key: "*",
        highWater,
        after: input.afterSequence,
        canReplay: (after) =>
          after <= highWater &&
          after >= prunedThrough(db) &&
          countAllEventsAfter(db, after) <= MAX_REPLAY_EVENTS,
        replay: (after) => readAllEventsAfter(db, after, SHELL_EVENT_TYPES),
        snapshot: () => ({ kind: "snapshot", snapshotSequence: highWater, shell: loadShell(db) }),
        accepts: (stored) => SHELL_EVENT_TYPES.includes(stored.event.type),
        toItem: (stored) => ({ kind: "event", sequence: stored.sequence, event: stored.event }),
      });
      shellSenders.add(send);
      return () => {
        shellSenders.delete(send);
        off();
      };
    },
  };
}

export type Subscriptions = ReturnType<typeof createSubscriptions>;
