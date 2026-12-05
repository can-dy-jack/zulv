import {
  isActiveRunStatus,
  type Command,
  type DomainEvent,
  type EffectRequest,
  type EffectType,
  type Project,
  type Run,
  type ThreadProjection,
} from "@zulv/contracts";

export type Decision =
  | {
      readonly ok: true;
      readonly events: ReadonlyArray<DomainEvent>;
      readonly effects: ReadonlyArray<EffectRequest>;
      readonly cancelEffectTypes?: ReadonlyArray<EffectType>;
    }
  | { readonly ok: false; readonly error: string };

export interface DecideContext {
  readonly now: string;
  readonly project: Project | null;
}

const reject = (error: string): Decision => ({ ok: false, error });

function runUpdated(run: Run, now: string): DomainEvent {
  return { type: "run.updated", threadId: run.threadId, occurredAt: now, payload: run };
}

/** 纯函数:不读库、不取时间、不生成 id。 */
export function decide(
  state: ThreadProjection | null,
  command: Command,
  ctx: DecideContext,
): Decision {
  switch (command.type) {
    case "thread.create": {
      if (state !== null) return reject("Thread already exists.");
      if (ctx.project === null) return reject("Unknown project.");
      const thread = {
        id: command.threadId,
        projectId: ctx.project.id,
        title: command.title,
        cwd: ctx.project.rootPath,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      };
      return {
        ok: true,
        effects: [],
        events: [
          { type: "thread.created", threadId: thread.id, occurredAt: ctx.now, payload: thread },
        ],
      };
    }

    case "message.dispatch": {
      if (state === null) return reject("Unknown thread.");
      if (command.text.trim() === "") return reject("Empty message.");
      if (state.runs.some((run) => isActiveRunStatus(run.status)))
        return reject("A run is already active.");
      if (
        state.runs.some((run) => run.id === command.runId) ||
        state.turnItems.some((item) => item.id === command.itemId)
      )
        return reject("Run or item id already exists.");
      const run: Run = {
        id: command.runId,
        threadId: state.thread.id,
        ordinal: state.runs.length + 1,
        status: "starting",
        userItemId: command.itemId,
        stopRequested: false,
        startedAt: null,
        completedAt: null,
        error: null,
      };
      const item = {
        id: command.itemId,
        threadId: state.thread.id,
        runId: run.id,
        ordinal: Math.max(0, ...state.turnItems.map((i) => i.ordinal)) + 1,
        type: "user_message" as const,
        status: "completed" as const,
        text: command.text,
        tool: null,
        updatedAt: ctx.now,
      };
      return {
        ok: true,
        events: [
          { type: "run.created", threadId: run.threadId, occurredAt: ctx.now, payload: run },
          { type: "turn-item.updated", threadId: run.threadId, occurredAt: ctx.now, payload: item },
        ],
        effects: [{ type: "provider-turn.start", runId: run.id }],
      };
    }

    case "run.interrupt": {
      if (state === null) return reject("Unknown thread.");
      const run = state.runs.find((r) => r.id === command.runId);
      // 幂等:没什么可停的
      if (run === undefined || !isActiveRunStatus(run.status) || run.stopRequested)
        return { ok: true, events: [], effects: [] };
      // 还没送到 provider:直接结束,并取消那条副作用
      if (run.status === "starting")
        return {
          ok: true,
          effects: [],
          cancelEffectTypes: ["provider-turn.start"],
          events: [runUpdated({ ...run, status: "interrupted", completedAt: ctx.now }, ctx.now)],
        };
      // 已送达:只记 stopRequested,终态由 provider 确认后经 ingestor 写入
      return {
        ok: true,
        events: [runUpdated({ ...run, stopRequested: true }, ctx.now)],
        effects: [{ type: "provider-turn.interrupt", runId: run.id }],
      };
    }

    case "runtime-request.respond": {
      if (state === null) return reject("Unknown thread.");
      const request = state.runtimeRequests.find((r) => r.id === command.requestId);
      if (request === undefined || request.status !== "pending")
        return reject("Request is not pending.");
      if (!request.options.some((o) => o.optionId === command.optionId))
        return reject("Unknown option.");
      const run = state.runs.find((r) => r.id === request.runId);
      if (run === undefined) return reject("Unknown run.");
      return {
        ok: true,
        events: [
          {
            type: "runtime-request.updated",
            threadId: request.threadId,
            occurredAt: ctx.now,
            payload: { ...request, status: "resolved", selectedOptionId: command.optionId },
          },
          runUpdated({ ...run, status: "running" }, ctx.now),
        ],
        effects: [
          { type: "runtime-request.respond", requestId: request.id, optionId: command.optionId },
        ],
      };
    }
  }
}
