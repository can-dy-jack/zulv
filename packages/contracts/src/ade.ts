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
  /** 新建 worktree 时从项目目录复制过去的文件和目录(被 .gitignore 的 `.env` 之类),一行一个相对路径;已有的不覆盖。服务端设置,只有 admin 能改。 */
  worktreeCopy: Schema.optionalKey(Schema.String),
  /** 删除 worktree 之前在其中运行的命令(停 dev server、清理端口);失败不挡住删除。服务端设置,只有 admin 能改。 */
  worktreeTeardown: Schema.optionalKey(Schema.String),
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

/**
 * 线程的权限模式:agent 要执行命令、改文件时怎么处理。
 * - approval-required:受监督,agent 每次要权限都问用户。
 * - auto-accept-edits:自动批准线程目录里的文件改动,其余照常问。
 * - smart-approve:agent 自己的分类器判断,安全的操作自动放行、有风险的才问(目前只有 Mistral Vibe 有);
 *   zulv 收到的权限请求照常问用户。界面只在 agent 声明支持时提供这一档。
 * - full-access:agent 要权限一律批准,不问。
 * 能原生切换的 agent(声明了 session mode)会切到对应的原生模式;不管有没有,agent 发来的权限请求
 * 都由 zulv 按这个模式处理(客户端策略,不是 agent 的沙箱)。没有权限请求的 agent(pi)不受影响。
 */
export const RuntimeMode = Schema.Literals([
  "approval-required",
  "auto-accept-edits",
  "smart-approve",
  "full-access",
]);
export type RuntimeMode = typeof RuntimeMode.Type;
export const DEFAULT_RUNTIME_MODE: RuntimeMode = "approval-required";
/** 从宽松到严格不重要,界面按这个顺序列出:先受监督,最后完全访问。 */
export const RUNTIME_MODES: ReadonlyArray<RuntimeMode> = RuntimeMode.literals;

/** 线程独占的 git worktree:cwd 指向它,线程之间对同一个仓库的改动互不干扰。 */
export const ThreadWorktree = Schema.Struct({
  path: Schema.String,
  branch: Schema.String,
  /** 从哪个分支切出来、合并时回到哪个分支(本地分支名,或 `origin/main` 这样的远端分支);旧线程没有。 */
  baseBranch: Schema.optionalKey(Schema.String),
});
export type ThreadWorktree = typeof ThreadWorktree.Type;

/** worktree 线程没指定分支名时用的分支。 */
export const defaultWorktreeBranch = (threadId: string) => `zulv/${threadId.slice(0, 8)}`;

/**
 * 分支名是否能放心交给 git:只允许字母数字和 `._/-`,不以 `-`、`/`、`.` 开头,
 * 不含 `..`、`//`、`@{`,不以 `/`、`.`、`.lock` 结尾,每一段都不以 `.` 开头。是 git 规则的一个保守子集。
 */
export function isValidBranchName(name: string): boolean {
  if (name.length < 1 || name.length > 100) return false;
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(name)) return false;
  if (name.includes("..") || name.includes("//") || name.includes("@{")) return false;
  if (name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) return false;
  return name.split("/").every((part) => !part.startsWith(".") && !part.endsWith(".lock"));
}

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
  "run.contextWindowFailed",
  "run.speedFailed",
  "run.runtimeModeFailed",
  "run.runtimeModePersisted",
  "run.planModeFailed",
  "run.planModeUnsupported",
  "run.attachmentMissing",
  "run.restoreFailed",
  "run.filesRestored",
  "run.agentInitiated",
  "run.ultracodeFailed",
  "run.outputLimit",
  "run.requestLimit",
  "run.retrying",
  "run.retryingNow",
  "run.retrySucceeded",
  "run.retryFailed",
  "run.retryingUncapped",
  "run.retryingUncappedNow",
  "run.retryFailedUncapped",
  "run.retryCancelled",
  "run.agentNotice",
  "run.goalPaused",
  "run.goalCleared",
  "run.goalStopFailed",
  "run.goalStarted",
  "run.goalResumed",
  "run.goalPausedNamed",
  "run.goalClearedNamed",
  "session.resumed",
  "session.fresh",
  "session.handoff",
  "session.handoffDelta",
  "session.compacted",
  "session.planEntered",
  "session.planExited",
  "session.planExitedMode",
  "project.missing",
  "project.iconInvalid",
  "project.busy",
  "project.notRemovable",
  "storage.busy",
  "storage.badDirectory",
  "storage.invalidBackup",
  "storage.backupFailed",
  "git.busy",
  "git.busyRestore",
  "directory.notFound",
  "directory.unreadable",
  "terminal.openFailed",
  "terminalResume.busy",
  "terminalResume.noSession",
  "editor.notLocal",
  "editor.unavailable",
  "editor.openFailed",
  "worktree.setupFailed",
  "title.generationFailed",
  "plugin.notFound",
  "plugin.builtin",
  "plugin.previewExpired",
  "plugin.invalid",
  "plugin.sourceFailed",
  "plugin.nameTaken",
  "plugin.notManual",
  "plugin.unknownServer",
  "plugin.promptDenied",
  "plugin.hookFailed",
  "plugin.stopContinued",
  "plugin.stopLimit",
  "plugin.stopQueued",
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
export const TitleRegeneration = Schema.Struct({
  requestId: Id,
  startedAt: Iso,
  /** `initial`:第一条消息触发的(agent 自己推来的标题可以顶替它);没有这个字段是用户点的或补起的。 */
  mode: Schema.optionalKey(Schema.Literal("initial")),
});
export type TitleRegeneration = typeof TitleRegeneration.Type;

/**
 * 线程当前会话的上下文用量(agent 上报的,或服务端估算的)。属于某个 agent 的某个会话:
 * 换了 agent、兜底压缩重开会话时清掉。
 */
export const ContextUsage = Schema.Struct({
  /** 上下文里现在有多少 token。 */
  used: Schema.Number,
  /** 上下文窗口大小;不知道是 null。 */
  size: Schema.NullOr(Schema.Number),
  /** 会话累计费用(agent 上报才有)。 */
  cost: Schema.optionalKey(Schema.Struct({ amount: Schema.Number, currency: Schema.String })),
  /**
   * agent 最近一次上报的 token 构成,用来算缓存命中率(`read / (input + read + write)`)。
   * `input` 是不含缓存部分的输入;口径是 agent 自己的(pi 是整个会话累计,ACP 是最近一个回合)。
   * 没上报就没有这个字段,界面不显示命中率。
   */
  cache: Schema.optionalKey(
    Schema.Struct({
      input: Schema.Number,
      read: Schema.Number,
      write: Schema.optionalKey(Schema.Number),
    }),
  ),
  /** 不是 agent 上报的,是服务端按对话文字估的(偏低)。 */
  estimated: Schema.optionalKey(Schema.Boolean),
  agentId: Id,
  /** agent 自己能压缩(pi 的 compact、ACP 的 /compact);否则由 zulv 兜底(先总结再重开会话)。 */
  nativeCompaction: Schema.Boolean,
  /** agent 快满时会自己压缩;为 false 时 zulv 按 `autoCompactPercent` 兜底自动压缩。 */
  autoCompacts: Schema.Boolean,
  updatedAt: Iso,
});
export type ContextUsage = typeof ContextUsage.Type;

export const ThreadFork = Schema.Struct({
  threadId: Id,
  title: Schema.String,
  throughOrdinal: Schema.Number,
});
export type ThreadFork = typeof ThreadFork.Type;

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
  /**
   * Claude Code 的 Ultracode 开关(让它自行编排多个子任务,更耗额度,和思考强度是两个独立的维度)。没有这个字段 = 不去动
   * agent 自己的设置(用户可能在设置文件里开着);`true` / `false` 是用户明确选的,每个回合开始前按它校准会话。
   * 可以用 thread.setUltracode 换(下一回合起生效);模型不支持时不生效;换 agent 时清掉。
   */
  ultracode: Schema.optionalKey(Schema.Boolean),
  /** 线程的权限模式;旧线程没有,当作 approval-required(并且不去动 agent 自己的模式)。可以用 thread.setRuntimeMode 换,立刻对之后的权限请求生效。 */
  runtimeMode: Schema.optionalKey(RuntimeMode),
  /**
   * 计划模式:agent 先调研、给出计划,经用户确认后才动手。和权限模式互不影响。没有这个字段 = 关,并且不去动 agent 自己的模式。
   * 用 thread.setPlanMode 开关(立刻应用到活着的会话);agent 自己退出计划(用户批准了计划)时由服务端关掉。
   */
  planMode: Schema.optionalKey(Schema.Boolean),
  /** 线程选的上下文大小(tokens,来自模型的 `contextWindows`);没有就是 agent 的默认。可以用 thread.setContextWindow 换(下一回合起生效)。 */
  contextWindow: Schema.optionalKey(Schema.Number),
  /**
   * 线程选的速度档(id 来自模型的 `speeds`,原样交给 agent);没有就是 agent 自己的设置。可以用 thread.setSpeed 换
   * (下一回合起生效);模型没有这一档时不生效;换 agent 时清掉。
   */
  speed: Schema.optionalKey(Id),
  /** 当前会话的上下文用量;不知道就没有。 */
  context: Schema.optionalKey(ContextUsage),
  /** agent 预测的用户下一条消息(一轮结束后给);用户发了新消息、换 agent、回退时清掉。 */
  promptSuggestion: Schema.optionalKey(Schema.String),
  /** 收纳(settled)的时刻;没有就是没收纳。收纳只改侧栏里的位置,新消息会自动取消。 */
  settledAt: Schema.optionalKey(Iso),
  /** 最近一次被取消收纳的时刻:算作一次活动,让线程重新计时,而不是从此免于自动收纳。 */
  unsettledAt: Schema.optionalKey(Iso),
  /** 置顶的时刻;没有就是没置顶。置顶的线程排在侧栏最上面(后置顶的在前),不会被自动收纳;手动收纳会取消置顶。 */
  pinnedAt: Schema.optionalKey(Iso),
  /** 从别的线程分支出来的:源线程(可能已被删除)、分支时它的标题、复制过来的最后一轮在本线程里的序号(0 = 没带历史)。 */
  forkedFrom: Schema.optionalKey(ThreadFork),
  /** 并行试多个方案时,同一批线程共用的编号;界面据此把它们归成一组、能互相对比。 */
  parallelGroup: Schema.optionalKey(Id),
});
export type Thread = typeof Thread.Type;

/**
 * 随消息发给 agent 的附件(本体存在服务端,经 uploadAttachment 上传)。两种:`IMAGE_MIME_TYPES` 里的图片
 * 整张随 prompt 发(getAttachment 能取回);其它文件存在服务端目录里,prompt 里只写绝对路径,agent 自己读。
 */
export const Attachment = Schema.Struct({
  id: Id,
  name: Schema.String,
  mimeType: Schema.String,
  size: Schema.Number,
});
export type Attachment = typeof Attachment.Type;

/** 一条消息最多带几个附件(图片和文件合计)、其中最多几张图片。 */
export const MAX_ATTACHMENTS = 10;
export const MAX_IMAGES = 4;
/** 图片单张最大字节数(整张放进 prompt);文件单个最大字节数(只给路径)。 */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_FILE_BYTES = 50 * 1024 * 1024;
/** 当图片发的类型;其它类型(包括 SVG、HEIC 这类图片)都当文件。 */
export const IMAGE_MIME_TYPES: ReadonlyArray<string> = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

/** 这个附件是不是整张随 prompt 发的图片(否则是只给路径的文件)。 */
export const isInlineImage = (attachment: Pick<Attachment, "mimeType">): boolean =>
  IMAGE_MIME_TYPES.includes(attachment.mimeType);

/** 按文件头判断是不是认得的图片类型(不信声明的 mimeType);最多看前 16 个字节。 */
export function sniffImageType(bytes: Uint8Array): string | null {
  const at = (offset: number, ...values: number[]) =>
    values.every((value, index) => bytes[offset + index] === value);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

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
  /** 压缩上下文的 run(不是一条消息):`userItemId` 指向它的 compaction 条目。 */
  kind: Schema.optionalKey(Schema.Literal("compact")),
  /** 压缩是谁发起的:用户(手动)还是 zulv 按阈值自动发起。 */
  compactTrigger: Schema.optionalKey(Schema.Literals(["manual", "auto"])),
  /** 压缩时要保留的内容(用户给的说明)。 */
  compactInstructions: Schema.optionalKey(Schema.String),
  /** 这个 run 开始时实际用的 agent 和模型(没有 `modelId` 就是 agent 的默认模型);旧 run 没有。界面据此画出换模型、换 Provider 的分隔线。 */
  agentId: Schema.optionalKey(Id),
  modelId: Schema.optionalKey(Id),
  /** 没指定 `modelId`(用 agent 的默认模型)时,会话在这个 run 开始时报告的实际模型;agent 没说就没有。时间线里回复上方的标识用它写出模型名。 */
  defaultModelId: Schema.optionalKey(Id),
  /** 这个 run 开始时会话实际用的思考强度(agent 报告的当前档,不论是不是线程选的);agent 没有这个概念或没说就没有。 */
  thinkingLevel: Schema.optionalKey(Id),
  /** 这个 run 是在计划模式里开始的(会话确实切进去了;回合中途再开关不改它)。时间线据此给那条消息打标签。 */
  planMode: Schema.optionalKey(Schema.Literal(true)),
  /**
   * 这个回合在追的目标(`/goal`)。agent 不报目标状态:回合在跑就是进行中,正常完成就是结束了,停止或失败是
   * 暂停,等用户继续或取消。`objective` 不知道时是空串;`resume` 是接着做要发的命令(agent 能原生暂停时才有,
   * 没有就重新设目标);`dropped` 是用户取消了。
   */
  goal: Schema.optionalKey(
    Schema.Struct({
      objective: Schema.String,
      resume: Schema.optionalKey(Schema.String),
      dropped: Schema.optionalKey(Schema.Literal(true)),
    }),
  ),
  /** 回退(thread.rewind)后重新开始的 run:编辑过的消息,或原样重发(重新生成、重试)。 */
  rewind: Schema.optionalKey(Schema.Literals(["edit", "regenerate"])),
  /**
   * 不是用户消息开始的回合,`userItemId` 都指向开头那条说明性的 notice。`agent`:agent 自己发起(例如 Codex 的
   * goal 续轮);`hook`:插件的 Stop hook 要求续轮,发给 agent 的内容在 `hookPrompt`。
   */
  origin: Schema.optionalKey(Schema.Literals(["agent", "hook"])),
  /** Stop hook 续轮发给 agent 的内容(各插件给的理由)。 */
  hookPrompt: Schema.optionalKey(Schema.String),
  /** 连续第几次 Stop hook 续轮(从 1 起)。 */
  hookDepth: Schema.optionalKey(Schema.Number),
  /** 这个回合的会话支持回合中途插话(run 开始运行时写上;压缩 run 没有)。 */
  steerable: Schema.optionalKey(Schema.Literal(true)),
  /** 排队中的消息正在插进当前回合、agent 还没确认送达;没送进去就照常排队。 */
  steering: Schema.optionalKey(Schema.Literal(true)),
  /** 插话已经送进了这个 run:消息条目归到那个 run,这个 run 记为 cancelled。 */
  steeredInto: Schema.optionalKey(Id),
});
export type Run = typeof Run.Type;

export const isCompactRun = (run: Pick<Run, "kind">): boolean => run.kind === "compact";

export const TurnItemType = Schema.Literals([
  "user_message",
  "assistant_message",
  "reasoning",
  "tool_call",
  "error",
  /** 系统说明(例如"已恢复此前的 agent 会话"),不是 agent 说的。 */
  "notice",
  /** 一次上下文压缩;`text` 是摘要(可能为空)。 */
  "compaction",
  /** agent 的待办清单(ACP 的 `plan` 更新,每次整份替换);`text` 是各项拼起来的纯文字。 */
  "plan",
]);
export type TurnItemType = typeof TurnItemType.Type;

export const TurnItemStatus = Schema.Literals(["running", "completed", "failed"]);
export type TurnItemStatus = typeof TurnItemStatus.Type;

/** 压缩条目的细节。`native`:agent 自己压缩;`fallback`:zulv 让 agent 写摘要再重开会话。 */
export const CompactionInfo = Schema.Struct({
  trigger: Schema.Literals(["manual", "auto"]),
  mode: Schema.Literals(["native", "fallback"]),
  tokensBefore: Schema.optionalKey(Schema.Number),
  tokensAfter: Schema.optionalKey(Schema.Number),
});
export type CompactionInfo = typeof CompactionInfo.Type;

/** 待办清单的一项。 */
export const PlanEntry = Schema.Struct({
  content: Schema.String,
  priority: Schema.Literals(["high", "medium", "low"]),
  status: Schema.Literals(["pending", "in_progress", "completed"]),
});
export type PlanEntry = typeof PlanEntry.Type;
/** 待办清单最多几项、每项最多几个字符;agent 提出的计划正文最多几个字符。 */
export const MAX_PLAN_ENTRIES = 100;
export const MAX_PLAN_ENTRY_CHARS = 500;
export const MAX_PROPOSED_PLAN_CHARS = 100_000;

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
  /** compaction 条目的细节。 */
  compaction: Schema.optionalKey(CompactionInfo),
  /** plan 条目的清单。 */
  plan: Schema.optionalKey(Schema.Struct({ entries: Schema.Array(PlanEntry) })),
  /** 退出计划模式的工具调用(ACP 的 `switch_mode`)带的计划正文(Markdown);时间线把它画成计划卡片。 */
  proposedPlan: Schema.optionalKey(Schema.String),
  tool: Schema.NullOr(
    Schema.Struct({
      kind: Schema.String,
      nativeId: Schema.String,
      /** 这次调用是派出一个子 agent(Claude 的 Agent / Task 工具);对话详情卡片据此列出子 agent。 */
      subagent: Schema.optionalKey(Schema.Literal(true)),
      /** 子 agent 内部的工具调用:派出它的那个调用的 `nativeId`。 */
      parentId: Schema.optionalKey(Schema.String),
      /** 有详情(命令、输出、diff)可看:正文不随条目推送,展开时用 `getToolDetail` 取。diff 带行数统计。 */
      detail: Schema.optionalKey(
        Schema.Struct({
          additions: Schema.optionalKey(Schema.Number),
          deletions: Schema.optionalKey(Schema.Number),
        }),
      ),
    }),
  ),
  updatedAt: Iso,
});
export type TurnItem = typeof TurnItem.Type;

/** 工具调用详情里的一块:一段输出文字,或一个文件的 diff(unified 格式的 hunk,不带文件头)。 */
export const ToolDetailBlock = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("text"),
    text: Schema.String,
    /** 太长时只留开头和结尾,中间省掉了。 */
    truncated: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("diff"),
    path: Schema.String,
    patch: Schema.String,
    additions: Schema.Number,
    deletions: Schema.Number,
    /** 内容太大,没有算 diff(patch 为空)或 patch 被截断了。 */
    truncated: Schema.optionalKey(Schema.Boolean),
  }),
]);
export type ToolDetailBlock = typeof ToolDetailBlock.Type;

/** 工具调用的详情:输入(命令行,或参数的 JSON)和输出。存在服务端单独的表里,按需取。 */
export const ToolDetail = Schema.Struct({
  input: Schema.optionalKey(Schema.String),
  blocks: Schema.Array(ToolDetailBlock),
  /** 用户在存储空间里清掉了旧对话的详情(和"本来就没有输出"分开说)。 */
  cleared: Schema.optionalKey(Schema.Literal(true)),
});
export type ToolDetail = typeof ToolDetail.Type;

export const RuntimeRequestOption = Schema.Struct({
  optionId: Schema.String,
  name: Schema.String,
  kind: Schema.String,
});
export type RuntimeRequestOption = typeof RuntimeRequestOption.Type;

/** 提问卡片里一个可选项。`value` 是回给 agent 的值,`label` 是显示的文字。 */
export const RuntimeQuestionOption = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  description: Schema.optionalKey(Schema.String),
});
export type RuntimeQuestionOption = typeof RuntimeQuestionOption.Type;

/**
 * agent 向用户提的一个问题(ACP 的表单请求 `elicitation/create` 里的一个字段)。
 * `single` 单选,`multi` 多选,`text` 没有选项、只填文字;`allowOther` 为真时选择题多一个"其他"文本框。
 */
export const RuntimeQuestion = Schema.Struct({
  key: Schema.String,
  /** 问题的短标题(Claude 的 header)。 */
  header: Schema.optionalKey(Schema.String),
  /** 问题正文。只有一个问题时正文在请求的 `title` 里,这里不写。 */
  prompt: Schema.optionalKey(Schema.String),
  kind: Schema.Literals(["single", "multi", "text"]),
  options: Schema.Array(RuntimeQuestionOption),
  allowOther: Schema.Boolean,
  /** 必答:没回答不能提交(可以跳过)。 */
  required: Schema.optionalKey(Schema.Boolean),
  /** `text` 题:多行文本框(pi 扩展的 `editor`)。 */
  multiline: Schema.optionalKey(Schema.Boolean),
  /** `text` 题:文本框里预填的文字,用户在它上面改。 */
  initialText: Schema.optionalKey(Schema.String),
});
export type RuntimeQuestion = typeof RuntimeQuestion.Type;

/** 用户对一个问题的回答:选中的 `value`(`text` 题为空)和"其他"/文本框里填的字。 */
export const RuntimeAnswer = Schema.Struct({
  key: Schema.String,
  values: Schema.Array(Schema.String),
  other: Schema.optionalKey(Schema.String),
});
export type RuntimeAnswer = typeof RuntimeAnswer.Type;

/** 提问请求的两个固定选项:提交回答、跳过(告诉 agent 用户没有回答)。 */
export const QUESTION_SUBMIT_OPTION = "submit";
export const QUESTION_SKIP_OPTION = "skip";
/** 打开链接请求的两个固定选项:打开(用户同意,界面在浏览器里打开 `url`)、取消。 */
export const URL_OPEN_OPTION = "open";
export const URL_CANCEL_OPTION = "cancel";

export const RuntimeRequest = Schema.Struct({
  id: Id,
  threadId: Id,
  runId: Id,
  title: Schema.String,
  options: Schema.Array(RuntimeRequestOption),
  /** 提问请求:agent 要用户回答的问题。有这个字段的请求画成提问卡片,选项只有提交和跳过。 */
  questions: Schema.optionalKey(Schema.Array(RuntimeQuestion)),
  /** 退出计划模式的请求:agent 提出的计划正文(Markdown)。界面据此画成计划卡片。 */
  plan: Schema.optionalKey(Schema.String),
  /**
   * 不挡回合的提问(Codex 的异步提问):agent 问完接着干活,回合不进入等待,回合结束后也还能回答;
   * 回答会作为一条插话(回合在跑)或新的一轮(空闲时)送回 agent。
   */
  background: Schema.optionalKey(Schema.Literal(true)),
  /**
   * agent 要用户在浏览器里打开的链接(ACP 的 URL 模式表单,比如 MCP 服务的 OAuth 登录;只收 http(s))。
   * 选项固定是 打开 / 取消,选打开时界面先打开它。
   */
  url: Schema.optionalKey(Schema.String),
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

/**
 * 回退时一个文件不还原的原因:本对话改过之后又在对话之外变过;另一个对话同时改过;
 * 分支出来的线程和原对话共用目录时,复制来的回合改的文件。
 */
export type RestoreSkipReason = "changed" | "parallel" | "inherited";

export interface RestorePreview {
  /** 会还原的文件,增删行数是"现在 → 还原后"。 */
  readonly files: ReadonlyArray<CheckpointFile>;
  readonly skipped: ReadonlyArray<{ readonly path: string; readonly reason: RestoreSkipReason }>;
  /** 有回合没记录到改动,那部分不会还原。 */
  readonly incomplete: boolean;
  /** 别的对话正在同一工作目录里运行,现在不能还原。 */
  readonly busy: boolean;
}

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
  eventOf("thread.pinned", Thread),
  eventOf("thread.unpinned", Thread),
  eventOf("thread.modelChanged", Thread),
  eventOf("thread.thinkingLevelChanged", Thread),
  eventOf("thread.ultracodeChanged", Thread),
  eventOf("thread.runtimeModeChanged", Thread),
  /** 计划模式开关变了(用户切换,或 agent 自己退出/进入计划;后者可能同时带着新的权限模式)。 */
  eventOf("thread.planModeChanged", Thread),
  eventOf("thread.agentChanged", Thread),
  eventOf("thread.contextWindowChanged", Thread),
  eventOf("thread.speedChanged", Thread),
  /** 上下文用量变了(agent 上报、估算、压缩后清掉)。不推给侧栏。 */
  eventOf("thread.contextChanged", Thread),
  /** 下一步建议变了(agent 给出、被清掉)。不推给侧栏。 */
  eventOf("thread.promptSuggestionChanged", Thread),
  /** 标题变了:用户改名、自动生成开始/结束/失败。 */
  eventOf("thread.titleChanged", Thread),
  /**
   * 回退:`runIds` 这些 run(连同它们的条目、请求、检查点)从投影里删掉,线程换成 `thread`。
   * 被删的总是线程末尾连续的一段 run;事件日志里的历史保留。
   * `usedAgentIds` 是回退后剩余回合里真正跑过的 agent(按最近使用排序),供侧栏同步图标。
   */
  eventOf(
    "thread.rewound",
    Schema.Struct({
      thread: Thread,
      runIds: Schema.Array(Id),
      usedAgentIds: Schema.optionalKey(Schema.Array(Id)),
    }),
  ),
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

/**
 * 快照里没带条目的早期 run(长对话分页):对话目录用的摘要,条目按需用 `getThreadItems` 取。
 * `lead` 是开启这一轮的条目(`run.userItemId`:用户消息或压缩条目),正文截到 `RUN_DIGEST_LEAD_MAX` 字;
 * `reply` 是最后一条非空回复的开头,截到 `RUN_DIGEST_REPLY_MAX` 字,没有为 ""。
 */
export const RunDigest = Schema.Struct({
  runId: Schema.String,
  lead: Schema.NullOr(TurnItem),
  reply: Schema.String,
});
export type RunDigest = typeof RunDigest.Type;
export const RUN_DIGEST_LEAD_MAX = 400;
export const RUN_DIGEST_REPLY_MAX = 600;

export const ThreadStreamItem = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshotSequence: Schema.Number,
    /** 快照只带最近几轮的条目(runs、请求、检查点是全的);更早的 run 在 `olderRuns` 里。 */
    projection: ThreadProjection,
    /** 有条目但条目没随快照发来的 run,按时间顺序。 */
    olderRuns: Schema.Array(RunDigest),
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
  /** 这个线程里真正跑过回合的 agent(按最近使用排序,最早的在前、最近用的在后,最多 5 个);还没跑过回合时省略。 */
  usedAgentIds: Schema.optionalKey(Schema.Array(Id)),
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
  /** 项目列表变了(添加、改设置、移除):项目不走事件日志,整份推过来,没有序号。 */
  Schema.Struct({
    kind: Schema.Literal("projects"),
    projects: Schema.Array(Project),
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
    /** worktree 线程从哪个分支切出、之后合并回哪个分支;不传就从项目当前的 HEAD 切、没有合并目标。 */
    baseBranch: Schema.optionalKey(Schema.String),
    /** worktree 的分支名;不传用 `zulv/<线程 id 前 8 位>`。必须是新分支。 */
    branchName: Schema.optionalKey(Schema.String),
    /**
     * 不新建 worktree,接着用这个已有的(`listWorktrees` 里同一项目的 `path`,线程还在用的或保留下来的)。
     * 要和 `worktree: true` 一起传,不能再给 `branchName`;`baseBranch` 可以给(合并回去的目标)。
     * 几个线程共用一个 worktree 时,删线程只有最后一个才会真的删掉它。
     */
    reuseWorktree: Schema.optionalKey(Schema.String),
    /** 并行试多个方案时,同一批线程共用的编号(任意字符串,调用方生成)。 */
    parallelGroup: Schema.optionalKey(Id),
    /** 用哪个 agent;不传就用服务端默认。 */
    agentId: Schema.optionalKey(Id),
    /** 用哪个模型(见 listAgentModels);不传就用 agent 自己的默认。 */
    modelId: Schema.optionalKey(Id),
    /** 用哪档思考强度;不传就用 agent 的默认。 */
    thinkingLevel: Schema.optionalKey(Id),
    /** 开着 Ultracode;不传就不去动 agent 自己的设置。 */
    ultracode: Schema.optionalKey(Schema.Boolean),
    /** 用多大的上下文(tokens);不传就用 agent 的默认。 */
    contextWindow: Schema.optionalKey(Schema.Number),
    /** 用哪档速度(见模型的 `speeds`);不传就不去动 agent 自己的设置。 */
    speed: Schema.optionalKey(Id),
    /** 权限模式;不传就是 approval-required。 */
    runtimeMode: Schema.optionalKey(RuntimeMode),
    /** 一开始就进入计划模式。 */
    planMode: Schema.optionalKey(Schema.Boolean),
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
    /**
     * 线程忙时尽量插进正在跑的回合(agent 支持插话时);送不进去就照常排队。线程空闲时忽略,照常开始。
     */
    steer: Schema.optionalKey(Schema.Boolean),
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
  /** 置顶/取消置顶(幂等);置顶已收纳的线程会同时取消收纳。 */
  Schema.Struct({ type: Schema.Literal("thread.pin"), commandId: Id, threadId: Id }),
  Schema.Struct({ type: Schema.Literal("thread.unpin"), commandId: Id, threadId: Id }),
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
  /** 开关线程的 Ultracode:下一个回合开始前才应用。 */
  Schema.Struct({
    type: Schema.Literal("thread.setUltracode"),
    commandId: Id,
    threadId: Id,
    ultracode: Schema.Boolean,
  }),
  /** 换线程的权限模式:立刻对之后的权限请求生效(有回合在跑也行;已经在等的请求不受影响)。 */
  Schema.Struct({
    type: Schema.Literal("thread.setRuntimeMode"),
    commandId: Id,
    threadId: Id,
    runtimeMode: RuntimeMode,
  }),
  /** 开关计划模式:立刻应用到活着的会话(有回合在跑也行),每个回合开始前也会再应用一次。 */
  Schema.Struct({
    type: Schema.Literal("thread.setPlanMode"),
    commandId: Id,
    threadId: Id,
    planMode: Schema.Boolean,
  }),
  /** 换线程用的上下文大小:下一个回合开始前才切过去;`null` 回到 agent 的默认。 */
  Schema.Struct({
    type: Schema.Literal("thread.setContextWindow"),
    commandId: Id,
    threadId: Id,
    contextWindow: Schema.NullOr(Schema.Number),
  }),
  /** 换线程用的速度档:下一个回合开始前才切过去;`null` 不再去动 agent 自己的设置。 */
  Schema.Struct({
    type: Schema.Literal("thread.setSpeed"),
    commandId: Id,
    threadId: Id,
    speed: Schema.NullOr(Id),
  }),
  /**
   * 压缩上下文:和消息一样排队,轮到它时 agent 能自己压缩就让它压(pi 的 compact、ACP 的 /compact),
   * 否则让 agent 写一份摘要、再重开会话,把摘要和之后的对话交接过去。线程里还没有完成的回合时被拒绝。
   */
  Schema.Struct({
    type: Schema.Literal("thread.compact"),
    commandId: Id,
    threadId: Id,
    runId: Id,
    itemId: Id,
    /** 压缩时要保留的内容(agent 支持才会交给它)。 */
    instructions: Schema.optionalKey(Schema.String),
  }),
  /**
   * 回退到某一轮重新开始:丢掉 `fromRunId` 及其之后的所有 run,用这一轮的消息(给了 `text`/`attachments` 就换成它们)
   * 立刻开始一个新 run。agent 的原生会话一并作废,新会话通过 context handoff 拿到之前的对话。
   * 线程里有进行中或排队中的 run 时被拒绝。`restoreFiles`:同时撤销本对话从这一轮起改过的文件(仅 Git 项目,之后又被别处改过的跳过)。
   */
  Schema.Struct({
    type: Schema.Literal("thread.rewind"),
    commandId: Id,
    threadId: Id,
    fromRunId: Id,
    runId: Id,
    itemId: Id,
    text: Schema.optionalKey(Schema.String),
    attachments: Schema.optionalKey(Schema.Array(Attachment)),
    restoreFiles: Schema.optionalKey(Schema.Boolean),
  }),
  /**
   * 从 `sourceThreadId` 分支出新线程 `threadId`:复制到 `throughRunId` 为止(含)的对话和设置;
   * `throughRunId` 为 null 只复制设置。源线程是 worktree 线程时,新 worktree 的文件按那一轮结束时的检查点还原。
   */
  Schema.Struct({
    type: Schema.Literal("thread.fork"),
    commandId: Id,
    threadId: Id,
    sourceThreadId: Id,
    throughRunId: Schema.NullOr(Id),
    title: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("run.interrupt"),
    commandId: Id,
    threadId: Id,
    runId: Id,
  }),
  /** 取消这个 run 上的目标;它还在跑就一并停止。 */
  Schema.Struct({
    type: Schema.Literal("run.dropGoal"),
    commandId: Id,
    threadId: Id,
    runId: Id,
  }),
  /**
   * 改一条排队中的消息,位置不变。`attachments` 只能是它原有图片的子集(可以去掉,不能加);不传就不动。
   * 已经开始的、压缩的 run 被拒绝。
   */
  Schema.Struct({
    type: Schema.Literal("run.editQueued"),
    commandId: Id,
    threadId: Id,
    runId: Id,
    text: Schema.String,
    attachments: Schema.optionalKey(Schema.Array(Attachment)),
  }),
  /**
   * 把一条排队中的消息插进正在跑的回合;送不进去就留在队列里。当前回合不支持插话、消息已经在插话或是压缩时被拒绝。
   */
  Schema.Struct({
    type: Schema.Literal("run.steer"),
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
    /** 提问请求选 `submit` 时用户的回答。 */
    answers: Schema.optionalKey(Schema.Array(RuntimeAnswer)),
  }),
]);
export type Command = typeof Command.Type;
export type CommandType = Command["type"];

export const EffectRequest = Schema.Union([
  Schema.Struct({ type: Schema.Literal("provider-turn.start"), runId: Id }),
  Schema.Struct({ type: Schema.Literal("provider-turn.interrupt"), runId: Id }),
  /** 把排队 run `runId` 的消息插进线程正在跑的回合;送不进去就去掉它的 `steering`,留在队列里。 */
  Schema.Struct({ type: Schema.Literal("provider-turn.steer"), runId: Id }),
  Schema.Struct({
    type: Schema.Literal("runtime-request.respond"),
    requestId: Id,
    optionId: Id,
    answers: Schema.optionalKey(Schema.Array(RuntimeAnswer)),
  }),
  Schema.Struct({ type: Schema.Literal("checkpoint.capture"), runId: Id }),
  /** 用便宜的模型给线程起标题:`requestId` 对不上线程当前的 `titleRegeneration` 就是过期,什么都不做。 */
  Schema.Struct({
    type: Schema.Literal("thread.title.generate"),
    requestId: Id,
    mode: Schema.Literals(["initial", "regenerate"]),
  }),
  /** 把线程的权限模式应用到活着的会话(原生模式要发给 agent)。没有会话就什么都不做:下一回合开始时会再应用一次。 */
  Schema.Struct({ type: Schema.Literal("provider-session.runtime-mode"), threadId: Id }),
  /** 把线程的计划模式开关应用到活着的会话。没有会话就什么都不做:下一回合开始时会再应用一次。 */
  Schema.Struct({ type: Schema.Literal("provider-session.plan-mode"), threadId: Id }),
  /** 用户改了线程标题:写进活着的会话(agent 自己的会话记录)。没有会话就算了:下一回合开始时会再写。 */
  Schema.Struct({ type: Schema.Literal("provider-session.title"), threadId: Id }),
  /** 兜底压缩完成后丢掉 agent 的旧会话(关进程、删会话记录),下一回合开新会话并交接摘要。幂等。 */
  Schema.Struct({ type: Schema.Literal("provider-session.reset"), agentId: Id }),
  /**
   * 回退的善后(排在新 run 的 provider-turn.start 之前):按需把工作区还原到 `fromRunOrdinal` 的基线检查点、
   * 清掉被丢弃回合的检查点 ref、关掉 agent 会话。还原失败时 `runId` 这个新 run 记为失败。
   */
  Schema.Struct({
    type: Schema.Literal("thread.rewind"),
    runId: Id,
    fromRunOrdinal: Schema.Number,
    restoreFiles: Schema.Boolean,
  }),
  /** 分支出来的线程:把源线程对应回合的检查点 ref 复制过来(`from` → `to` 是 run 序号),再准备工作区。幂等。 */
  Schema.Struct({
    type: Schema.Literal("thread.fork.prepare"),
    sourceThreadId: Id,
    refs: Schema.Array(Schema.Struct({ from: Schema.Number, to: Schema.Number })),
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
/** 压缩时的保留说明最长多少个字符。 */
export const MAX_COMPACT_INSTRUCTIONS_CHARS = 2000;
/** 线程里最多同时排队的消息数。 */
export const MAX_QUEUED_RUNS = 20;
/** 侧栏显示的"最近一次 run":排队中和排队时被取消的不算。 */
export const isShellVisibleRun = (run: Pick<Run, "status">): boolean =>
  run.status !== "queued" && run.status !== "cancelled";
/** 侧栏里最多并排显示的 Provider 图标个数(1 个最近用过的 + 最多 4 个更早用过的)。 */
export const MAX_USED_AGENTS = 5;

/** 把一次实际跑起来的 run 用到的 agent 并进"已用过的 agent"列表(最早的在前、最近用的在后,最多 5 个)。 */
export function recordUsedAgent(
  existing: ReadonlyArray<string> | undefined,
  run: Pick<Run, "agentId" | "kind" | "status">,
): ReadonlyArray<string> | undefined {
  if (run.agentId === undefined || isCompactRun(run) || !isShellVisibleRun(run)) return existing;
  const list = existing ?? [];
  if (list.at(-1) === run.agentId) return existing;
  const next = list.filter((id) => id !== run.agentId);
  next.push(run.agentId);
  return next.slice(-MAX_USED_AGENTS);
}

/** 按 run 顺序算出线程里真正跑过回合的 agent(去重,最早的在前、最近用的在后,最多 5 个)。 */
export function usedAgentsFromRuns(
  runs: ReadonlyArray<Pick<Run, "agentId" | "kind" | "status">>,
): string[] {
  let used: ReadonlyArray<string> | undefined;
  for (const run of runs) used = recordUsedAgent(used, run);
  return used === undefined ? [] : [...used];
}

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
