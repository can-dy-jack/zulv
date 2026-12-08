import * as Schema from "effect/Schema";

// ADE 的领域模型:实体、命令、事件、流项。见 docs/ADE-MVP.md 第 2 节。
// 事件的 payload 永远是实体的完整最新值,投影与客户端 reducer 都只是"按 id 覆盖"。

const Iso = Schema.String;
const Id = Schema.String;
const Ordinal = Schema.Number.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThan(0)));

export const Project = Schema.Struct({
  id: Id,
  name: Schema.String,
  rootPath: Schema.String,
  isGit: Schema.Boolean,
  /** worktree 第一次创建后在其中运行的命令(如 `pnpm install`);没有就不运行。服务端设置,只有 admin 能改。 */
  worktreeSetup: Schema.optionalKey(Schema.String),
  /** 新建线程的默认工作区模式(仅 Git 项目有意义);没有就是 "local"。 */
  defaultThreadMode: Schema.optionalKey(Schema.Literals(["local", "worktree"])),
  /** 用户指定的图标文件:绝对路径,或相对项目目录的路径;没有就自动查找。服务端设置,只有 admin 能改。 */
  iconPath: Schema.optionalKey(Schema.String),
});
export type Project = typeof Project.Type;

/** 服务端托管的"无项目":线程各自在它根目录下的独立子目录里工作。不是 Git 仓库。 */
export const SCRATCH_PROJECT_ID = "scratch";
export const isScratchProject = (project: Pick<Project, "id">): boolean =>
  project.id === SCRATCH_PROJECT_ID;

/** 线程独占的 git worktree:cwd 指向它,线程之间对同一个仓库的改动互不干扰。 */
export const ThreadWorktree = Schema.Struct({ path: Schema.String, branch: Schema.String });
export type ThreadWorktree = typeof ThreadWorktree.Type;

/** 服务端产生的、需要按界面语言翻译的提示。`text` 里仍存英文兜底,给 MCP/agent 和旧客户端用。 */
export const ServerMessageKey = Schema.Literals([
  "run.restarted",
  "run.threadMissing",
  "run.worktreeFailed",
  "run.cwdFailed",
  "run.agentStartFailed",
  "run.agentMissing",
  "run.agentDisabled",
  "run.thinkingLevelFailed",
  "run.attachmentMissing",
  "session.resumed",
  "session.fresh",
  "session.handoff",
  "session.handoffDelta",
  "project.missing",
  "project.iconInvalid",
  "directory.notFound",
  "directory.unreadable",
  "terminal.openFailed",
  "worktree.setupFailed",
  "title.generationFailed",
]);
export type ServerMessageKey = typeof ServerMessageKey.Type;

export const MessageParams = Schema.Record(Schema.String, Schema.String);
export type MessageParams = typeof MessageParams.Type;

export const MessageRef = Schema.Struct({
  key: ServerMessageKey,
  params: Schema.optionalKey(MessageParams),
});
export type MessageRef = typeof MessageRef.Type;

/** 正在自动生成标题:`requestId` 是触发它的命令 id,只有它对得上的结果才会生效(其间被改名、又被重新触发都算过期)。 */
export const TitleRegeneration = Schema.Struct({ requestId: Id, startedAt: Iso });
export type TitleRegeneration = typeof TitleRegeneration.Type;

export const Thread = Schema.Struct({
  id: Id,
  projectId: Id,
  title: Schema.String,
  /** 标题是用户自己定的(手动改名,或创建时明确给的):不会再被自动生成的标题覆盖;重新生成标题成功后才会取消它。 */
  titleRenamed: Schema.optionalKey(Schema.Boolean),
  /** 正在自动生成标题(第一条消息之后,或用户点了"重新生成标题");期间 `title` 是临时的。 */
  titleRegeneration: Schema.optionalKey(TitleRegeneration),
  /** 上一次自动生成标题失败的原因;下一次改标题或重新生成时清掉。 */
  titleError: Schema.optionalKey(MessageRef),
  cwd: Schema.String,
  createdAt: Iso,
  updatedAt: Iso,
  worktree: Schema.optionalKey(ThreadWorktree),
  /** 线程用的 agent(创建时选,之后可以用 thread.setAgent 换,换了之后带着此前的对话开新会话)。旧线程没有,运行时当作服务端默认 agent。 */
  agentId: Schema.optionalKey(Id),
  /** 线程用的模型;id 来自 agent 自己的模型列表,原样交还给它。没有就是 agent 的默认。创建时选,之后可以用 thread.setModel 换(下一回合起生效)。 */
  modelId: Schema.optionalKey(Id),
  /** 线程用的思考强度;id 来自模型的强度列表,原样交给 agent。没有就是 agent 的默认。可以用 thread.setThinkingLevel 换(下一回合起生效);模型不支持这一档时当作默认。 */
  thinkingLevel: Schema.optionalKey(Id),
  /** 收纳(settled)的时刻;没有就是没收纳。收纳只改侧栏里的位置,新消息会自动取消。 */
  settledAt: Schema.optionalKey(Iso),
  /** 最近一次被取消收纳的时刻:算作一次活动,让线程重新计时,而不是从此免于自动收纳。 */
  unsettledAt: Schema.optionalKey(Iso),
});
export type Thread = typeof Thread.Type;

/** 随消息发给 agent 的图片(本体存在服务端,经 uploadAttachment 上传、getAttachment 取回)。 */
export const Attachment = Schema.Struct({
  id: Id,
  name: Schema.String,
  mimeType: Schema.String,
  size: Schema.Number,
});
export type Attachment = typeof Attachment.Type;

/** 一条消息最多带几个附件、单个最大字节数、允许的类型。 */
export const MAX_ATTACHMENTS = 4;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_MIME_TYPES: ReadonlyArray<string> = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

export const RunStatus = Schema.Literals([
  "queued",
  "starting",
  "running",
  "waiting",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);
export type RunStatus = typeof RunStatus.Type;

/** 排队中的 run 还没开始,不占用线程;"cancelled" 是在排队时被取消的 run。 */
export const ACTIVE_RUN_STATUSES: ReadonlyArray<RunStatus> = ["starting", "running", "waiting"];
export const isActiveRunStatus = (status: RunStatus): boolean =>
  ACTIVE_RUN_STATUSES.includes(status);

export const Run = Schema.Struct({
  id: Id,
  threadId: Id,
  ordinal: Ordinal,
  status: RunStatus,
  userItemId: Id,
  stopRequested: Schema.Boolean,
  startedAt: Schema.NullOr(Iso),
  completedAt: Schema.NullOr(Iso),
  error: Schema.NullOr(Schema.String),
  /** 排队中的消息正文;轮到它开始时才生成用户消息条目(这样时间线顺序才对),之后去掉。 */
  queuedText: Schema.optionalKey(Schema.String),
  /** 排队中的消息带的附件;和 `queuedText` 一起在轮到它开始时转成用户消息条目。 */
  queuedAttachments: Schema.optionalKey(Schema.Array(Attachment)),
});
export type Run = typeof Run.Type;

export const TurnItemType = Schema.Literals([
  "user_message",
  "assistant_message",
  "reasoning",
  "tool_call",
  "error",
  /** 系统说明(例如"已恢复此前的 agent 会话"),不是 agent 说的。 */
  "notice",
]);
export type TurnItemType = typeof TurnItemType.Type;

export const TurnItemStatus = Schema.Literals(["running", "completed", "failed"]);
export type TurnItemStatus = typeof TurnItemStatus.Type;

export const TurnItem = Schema.Struct({
  id: Id,
  threadId: Id,
  runId: Id,
  ordinal: Ordinal,
  type: TurnItemType,
  status: TurnItemStatus,
  text: Schema.String,
  /** 用户消息带的附件。 */
  attachments: Schema.optionalKey(Schema.Array(Attachment)),
  /** 服务端生成的提示(notice / error)的翻译 key;没有就直接显示 `text`。 */
  message: Schema.optionalKey(MessageRef),
  tool: Schema.NullOr(Schema.Struct({ kind: Schema.String, nativeId: Schema.String })),
  updatedAt: Iso,
});
export type TurnItem = typeof TurnItem.Type;

export const RuntimeRequestOption = Schema.Struct({
  optionId: Schema.String,
  name: Schema.String,
  kind: Schema.String,
});
export type RuntimeRequestOption = typeof RuntimeRequestOption.Type;

export const RuntimeRequest = Schema.Struct({
  id: Id,
  threadId: Id,
  runId: Id,
  title: Schema.String,
  options: Schema.Array(RuntimeRequestOption),
  status: Schema.Literals(["pending", "resolved", "cancelled"]),
  selectedOptionId: Schema.NullOr(Schema.String),
});
export type RuntimeRequest = typeof RuntimeRequest.Type;

export const CheckpointFile = Schema.Struct({
  path: Schema.String,
  additions: Schema.Number,
  deletions: Schema.Number,
});
export type CheckpointFile = typeof CheckpointFile.Type;

export const Checkpoint = Schema.Struct({
  runId: Id,
  threadId: Id,
  capturedAt: Iso,
  files: Schema.Array(CheckpointFile),
});
export type Checkpoint = typeof Checkpoint.Type;

const eventOf = <const T extends string, P extends Schema.Constraint>(type: T, payload: P) =>
  Schema.Struct({
    type: Schema.Literal(type),
    threadId: Id,
    occurredAt: Iso,
    payload,
  });

export const DomainEvent = Schema.Union([
  eventOf("thread.created", Thread),
  eventOf("thread.deleted", Schema.Struct({ id: Id })),
  eventOf("thread.settled", Thread),
  eventOf("thread.unsettled", Thread),
  eventOf("thread.modelChanged", Thread),
  eventOf("thread.thinkingLevelChanged", Thread),
  eventOf("thread.agentChanged", Thread),
  /** 标题变了:用户改名、自动生成开始/结束/失败。 */
  eventOf("thread.titleChanged", Thread),
  eventOf("run.created", Run),
  eventOf("run.updated", Run),
  eventOf("turn-item.updated", TurnItem),
  eventOf("runtime-request.updated", RuntimeRequest),
  eventOf("checkpoint.captured", Checkpoint),
]);
export type DomainEvent = typeof DomainEvent.Type;
export type DomainEventType = DomainEvent["type"];

export const ThreadProjection = Schema.Struct({
  thread: Thread,
  runs: Schema.Array(Run),
  turnItems: Schema.Array(TurnItem),
  runtimeRequests: Schema.Array(RuntimeRequest),
  checkpoints: Schema.Array(Checkpoint),
});
export type ThreadProjection = typeof ThreadProjection.Type;

export const ThreadStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshotSequence: Schema.Number,
    projection: ThreadProjection,
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    sequence: Schema.Number,
    event: DomainEvent,
  }),
]);
export type ThreadStreamItem = typeof ThreadStreamItem.Type;

export const ShellThread = Schema.Struct({
  thread: Thread,
  latestRun: Schema.NullOr(Run),
});
export type ShellThread = typeof ShellThread.Type;

export const ShellSnapshot = Schema.Struct({
  projects: Schema.Array(Project),
  threads: Schema.Array(ShellThread),
});
export type ShellSnapshot = typeof ShellSnapshot.Type;

export const ShellStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshotSequence: Schema.Number,
    shell: ShellSnapshot,
  }),
  Schema.Struct({
    kind: Schema.Literal("event"),
    sequence: Schema.Number,
    event: DomainEvent,
  }),
]);
export type ShellStreamItem = typeof ShellStreamItem.Type;

/** 客户端能发的命令;所有 id 由客户端生成,重发时不变。 */
export const Command = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("thread.create"),
    commandId: Id,
    threadId: Id,
    projectId: Id,
    title: Schema.String,
    /** 标题是调用方明确给的(不是占位名):第一条消息之后不再自动生成标题。 */
    titleRenamed: Schema.optionalKey(Schema.Boolean),
    /** 为这个线程建独立的 git worktree(项目必须是 Git 仓库)。 */
    worktree: Schema.optionalKey(Schema.Boolean),
    /** 用哪个 agent;不传就用服务端默认。 */
    agentId: Schema.optionalKey(Id),
    /** 用哪个模型(见 listAgentModels);不传就用 agent 自己的默认。 */
    modelId: Schema.optionalKey(Id),
    /** 用哪档思考强度;不传就用 agent 的默认。 */
    thinkingLevel: Schema.optionalKey(Id),
  }),
  Schema.Struct({
    type: Schema.Literal("message.dispatch"),
    commandId: Id,
    threadId: Id,
    runId: Id,
    itemId: Id,
    text: Schema.String,
    /** 附件(先用 uploadAttachment 上传);当前模型已知不支持图片时被拒绝。 */
    attachments: Schema.optionalKey(Schema.Array(Attachment)),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.delete"),
    commandId: Id,
    threadId: Id,
    /** 同时丢弃线程的 worktree 目录和分支(未合并的改动会丢失);false 则只删线程,worktree 保留。 */
    discardWorktree: Schema.Boolean,
  }),
  /** 收纳线程:有运行中或排队中的 run 时被拒绝。`ifIdleBefore` 给定时(自动收纳)会再核对一次最近活动。 */
  Schema.Struct({
    type: Schema.Literal("thread.settle"),
    commandId: Id,
    threadId: Id,
    ifIdleBefore: Schema.optionalKey(Iso),
  }),
  Schema.Struct({ type: Schema.Literal("thread.unsettle"), commandId: Id, threadId: Id }),
  /** 手动改名:此后标题不再被自动生成覆盖(直到用户点"重新生成标题");也会取消正在进行的自动生成。 */
  Schema.Struct({
    type: Schema.Literal("thread.rename"),
    commandId: Id,
    threadId: Id,
    title: Schema.String,
  }),
  /** 用整段对话重新生成标题(已经在生成就什么都不做);线程里还没有消息时被拒绝。 */
  Schema.Struct({ type: Schema.Literal("thread.regenerateTitle"), commandId: Id, threadId: Id }),
  /**
   * 换线程用的 agent:关掉的 agent 会被拒绝;有回合在跑也行,在跑的回合不受影响,下一个回合开一个全新的会话,
   * 此前的对话记录作为上下文随第一条消息交给它(context handoff);
   * 模型 id 属于具体的 agent,所以换了之后回到新 agent 的默认,除非同时给 `modelId`。
   */
  Schema.Struct({
    type: Schema.Literal("thread.setAgent"),
    commandId: Id,
    threadId: Id,
    agentId: Id,
    modelId: Schema.optionalKey(Id),
  }),
  /** 换线程用的模型:有回合在跑也行,下一个回合开始前才切过去。只能换成具体的模型,回不到"默认"。 */
  Schema.Struct({
    type: Schema.Literal("thread.setModel"),
    commandId: Id,
    threadId: Id,
    modelId: Id,
  }),
  /** 换线程用的思考强度:下一个回合开始前才切过去;`null` 回到 agent 的默认。 */
  Schema.Struct({
    type: Schema.Literal("thread.setThinkingLevel"),
    commandId: Id,
    threadId: Id,
    thinkingLevel: Schema.NullOr(Id),
  }),
  Schema.Struct({
    type: Schema.Literal("run.interrupt"),
    commandId: Id,
    threadId: Id,
    runId: Id,
  }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    commandId: Id,
    threadId: Id,
    requestId: Id,
    optionId: Id,
  }),
]);
export type Command = typeof Command.Type;
export type CommandType = Command["type"];

export const EffectRequest = Schema.Union([
  Schema.Struct({ type: Schema.Literal("provider-turn.start"), runId: Id }),
  Schema.Struct({ type: Schema.Literal("provider-turn.interrupt"), runId: Id }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    requestId: Id,
    optionId: Id,
  }),
  Schema.Struct({ type: Schema.Literal("checkpoint.capture"), runId: Id }),
  /** 用便宜的模型给线程起标题:`requestId` 对不上线程当前的 `titleRegeneration` 就是过期,什么都不做。 */
  Schema.Struct({
    type: Schema.Literal("thread.title.generate"),
    requestId: Id,
    mode: Schema.Literals(["initial", "regenerate"]),
  }),
  /** 线程删除后的善后:关掉 agent 会话、删检查点的隐藏 ref、按需删除 worktree 和分支。幂等,可重放。 */
  Schema.Struct({
    type: Schema.Literal("thread.cleanup"),
    threadId: Id,
    projectId: Id,
    worktree: Schema.optionalKey(ThreadWorktree),
    discardWorktree: Schema.Boolean,
  }),
]);
export type EffectRequest = typeof EffectRequest.Type;
export type EffectType = EffectRequest["type"];

/** 标题最长多少个字符(手动改名按它截断,界面输入框也用它)。 */
export const MAX_THREAD_TITLE_CHARS = 200;
/** 线程里最多同时排队的消息数。 */
export const MAX_QUEUED_RUNS = 20;
/** 侧栏显示的"最近一次 run":排队中和排队时被取消的不算。 */
export const isShellVisibleRun = (run: Run): boolean =>
  run.status !== "queued" && run.status !== "cancelled";

/**
 * 线程最近一次活动的时刻:创建、取消收纳、最近一个 run 的开始/结束里最晚的一个。
 * 只用线程和它最近的 run 算(侧栏排序、自动收纳的"不活跃"判断共用),新消息在 run 开始前不会推进它。
 */
export const threadActivityAt = (
  thread: Pick<Thread, "createdAt" | "unsettledAt">,
  latestRun: Pick<Run, "startedAt" | "completedAt"> | null,
): string =>
  [
    thread.createdAt,
    thread.unsettledAt,
    latestRun?.startedAt,
    latestRun?.completedAt,
  ].reduce<string>((latest, value) => (value != null && value > latest ? value : latest), "");
