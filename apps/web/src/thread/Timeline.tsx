import {
  isActiveRunStatus,
  type Attachment,
  type Checkpoint,
  type CreditAmount,
  type ThreadSearchResult,
  type CheckpointFile,
  type Run,
  type RunDigest,
  type ThreadFork,
  type TurnItem,
} from "@zulv/contracts";
import { useAgents } from "../agents/agents.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { AttachmentThumbs } from "../composer/AttachmentThumbs.tsx";
import { formatCredits } from "./usageView.ts";
import {
  ArrowDown,
  ArrowRightLeft,
  BookmarkPlus,
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  CornerDownRight,
  FileDiff,
  FilePen,
  FileText,
  GitBranch,
  Globe,
  Layers,
  ListChecks,
  Pencil,
  RotateCcw,
  Search,
  Terminal,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useTranslation } from "../i18n/index.ts";
import { useDateTimeFormat, useToday } from "../i18n/format.ts";
import { itemText } from "../i18n/messages.ts";
import { RichText } from "../markdown/RichText.tsx";
import styles from "./Timeline.module.css";
import bubbleStyles from "./userBubble.module.css";
import { useBubbleStyle } from "./bubbleStyle.ts";
import { CompactionRow } from "./CompactionRow.tsx";
import { PlanChecklist } from "./PlanChecklist.tsx";
import { PlanRow } from "./PlanRow.tsx";
import { HandoffRow, ModelSwitchRow, ResponderRow } from "./HandoffRow.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { FadeIn } from "../ui/Motion.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { useFollowBottom } from "./useFollowBottom.ts";
import { dockHeight, useFollowEnd } from "./useFollowEnd.ts";
import { ThreadFindBar } from "./ThreadFindBar.tsx";
import { FindQueryContext, hasOccurrence } from "../ui/textFind.ts";
import { useThrottledValue } from "./useThrottledValue.ts";
import { useTallEnoughToFold } from "./useTallEnoughToFold.ts";
import { ToolDetailView } from "./ToolDetailView.tsx";
import { FileLink } from "../panels/FileLink.tsx";
import { createPromptItem } from "../prompts/promptStore.ts";
import { useScopes } from "../state/hooks.ts";
import { FileLinkContext, mentionSegments, toolTarget } from "../panels/fileLinks.ts";
import { RewindDialog, type RestorePreview } from "./RewindDialog.tsx";
import { OutlineRail } from "./OutlineRail.tsx";
import { useThreadViewPrefs } from "./threadViewPrefs.ts";
import { buildOutline, OUTLINE_MIN_ENTRIES } from "./outline.ts";
import {
  buildTimelineRows,
  formatDuration,
  partitionTimelineTurns,
  rowRunId,
  runsRevealedByFind,
  sameRows,
  summarizeWork,
  thoughtPreview,
  toolAction,
  type TimelineRow,
  type TimelineTurn,
} from "./timelineRows.ts";
import {
  extendDown,
  extendUp,
  initialWindow,
  resolveWindow,
  windowContents,
  windowFor,
  windowRuns,
  type RunWindow,
} from "./timelineWindow.ts";

const toolIcons: Record<string, LucideIcon> = {
  read: FileText,
  edit: FilePen,
  delete: Trash2,
  move: ArrowRightLeft,
  search: Search,
  execute: Terminal,
  think: Brain,
  fetch: Globe,
};

const entryIcon = (item: TurnItem): LucideIcon =>
  item.type === "reasoning" ? Brain : (toolIcons[item.tool?.kind ?? ""] ?? Wrench);

// 对话内查找:命中离滚动区顶部至少这么远才算看得见(上面浮着查找栏),离底部输入区至少这么远
const FIND_TOP_INSET_PX = 56;
const FIND_BOTTOM_INSET_PX = 16;

// 流式文本最多每 STREAM_THROTTLE_MS 渲染一次 Markdown(和服务端合并输出的间隔一致);结束时立刻补齐
const STREAM_THROTTLE_MS = 50;

interface TimelineActions {
  readonly toggleRun: (runId: string) => void;
  readonly toggleGroup: (groupId: string) => void;
  /** 用户展开了什么:内容在下方长出来,别再贴底(见 useFollowEnd 的 release)。 */
  readonly onExpand: () => void;
  readonly openDiff: (runId: string) => void;
  /** 打开分支的源线程;源线程已经没了时为 null。 */
  readonly openForkSource: (() => void) | null;
}

export interface EditedMessage {
  readonly text: string;
  readonly attachments: ReadonlyArray<Attachment>;
}

/** 回退(编辑、重新生成、重试)和分支。时间线只管入口,命令由线程页组装。 */
export interface TimelineRewind {
  /** 现在不能回退的原因(只读、有回合在跑、Provider 不可用);null = 可以。 */
  readonly blocked: string | null;
  /** 线程直接在项目目录里工作(不是 worktree):还原文件会动到用户自己的改动。 */
  readonly sharedDirectory: boolean;
  /** 回到这一轮会丢掉之后的几轮(不含这一轮)。 */
  readonly laterTurns: (runId: string) => number;
  /** 勾选"还原文件"会动哪些文件;不能还原时为 null。 */
  readonly preview: (runId: string) => Promise<ReadonlyArray<CheckpointFile> | null>;
  /** 编辑一条用户消息:把它放回底部输入框,发送时才从这一轮重新开始。 */
  readonly beginEdit: (item: TurnItem) => void;
  /** 从这一轮重新开始;`message` 是编辑后的消息,不给就原样重发。 */
  readonly rewind: (
    runId: string,
    input: { readonly message?: EditedMessage; readonly restoreFiles: boolean },
  ) => void;
  /** 分支到新对话:复制到某一轮为止(`through`)或某一轮之前(`before`),`message` 给了就在新对话里接着发;只读时为 null。 */
  readonly fork:
    | ((
        point: { readonly through: string } | { readonly before: string },
        message?: EditedMessage,
      ) => void)
    | null;
}

const RewindContext = createContext<TimelineRewind | null>(null);

/** 计划模式下最后一轮正常结束:它的回复下面有"按计划实施"。 */
export interface TimelinePlanAction {
  readonly runId: string;
  readonly implement: () => void;
}
const PlanActionContext = createContext<TimelinePlanAction | null>(null);
/** 每个回合用掉的点数(Kiro 的 credits,`ThreadStats.credits.byRun`),按 run id。 */
const CreditsContext = createContext<Readonly<Record<string, ReadonlyArray<CreditAmount>>>>({});

/** 线程当前用的 Provider(agent id):run 还在 starting 时,"正在启动 xx"要用它的名字和图标。 */
const ThreadAgentContext = createContext<string | null>(null);

/** `useToday()`:消息时间按它判断是不是今天 / 昨天,过了零点经 context 穿过 memo 的行更新。 */
const TodayContext = createContext<number | null>(null);

const ActionsContext = createContext<TimelineActions>({
  toggleRun: () => {},
  toggleGroup: () => {},
  onExpand: () => {},
  openDiff: () => {},
  openForkSource: null,
});

/** 重新生成 / 重试:会丢掉之后的回合、或者有文件可以还原时先确认,否则直接开始。 */
function RewindButton({
  runId,
  kind,
}: {
  readonly runId: string;
  readonly kind: "regenerate" | "retry";
}) {
  const { t } = useTranslation();
  const rewind = useContext(RewindContext);
  const [checking, setChecking] = useState(false);
  const [confirm, setConfirm] = useState<{ preview: RestorePreview; laterTurns: number } | null>(
    null,
  );
  if (rewind === null) return null;
  const label = kind === "retry" ? t("timeline.retry") : t("timeline.regenerate");
  const begin = async () => {
    const laterTurns = rewind.laterTurns(runId);
    setChecking(true);
    const preview = await rewind.preview(runId).catch(() => null);
    setChecking(false);
    if (laterTurns === 0 && (preview === null || preview.length === 0))
      rewind.rewind(runId, { restoreFiles: false });
    else setConfirm({ preview, laterTurns });
  };
  const disabled = rewind.blocked !== null || checking;
  return (
    <>
      {kind === "retry" ? (
        <Button
          variant="ghost"
          size="xs"
          title={rewind.blocked ?? label}
          disabled={disabled}
          onClick={() => void begin()}
        >
          <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
          {label}
        </Button>
      ) : (
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={label}
          title={rewind.blocked ?? label}
          disabled={disabled}
          onClick={() => void begin()}
        >
          <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
        </Button>
      )}
      <RewindDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        kind={kind}
        laterTurns={confirm?.laterTurns ?? 0}
        preview={confirm?.preview ?? null}
        sharedDirectory={rewind.sharedDirectory}
        onConfirm={(restoreFiles) => rewind.rewind(runId, { restoreFiles })}
      />
    </>
  );
}

function CopyButton({ text }: { readonly text: string }) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  return (
    <Button
      variant="ghost"
      size="xs"
      icon
      aria-label={t("common.copy")}
      title={copied ? t("common.copied") : t("common.copy")}
      onClick={() => copy(text)}
    >
      <CopyIcon copied={copied} size={13} />
    </Button>
  );
}

function SavePromptButton({ text }: { readonly text: string }) {
  const { t } = useTranslation();
  const scopes = useScopes();
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  if (!scopes.has("write") || text.trim() === "") return null;
  async function save() {
    if (state === "saving") return;
    setState("saving");
    try {
      await createPromptItem({ content: text });
      setState("saved");
      if (timer.current !== null) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setState("idle"), 1800);
    } catch {
      setState("idle");
    }
  }
  const saved = state === "saved";
  return (
    <Button
      variant="ghost"
      size="xs"
      icon
      disabled={state === "saving"}
      aria-label={t("prompts.saveFromMessage")}
      title={saved ? t("prompts.savedFromMessage") : t("prompts.saveFromMessage")}
      data-save-prompt
      onClick={() => void save()}
    >
      {saved ? (
        <Check size={13} strokeWidth={2} aria-hidden />
      ) : (
        <BookmarkPlus size={13} strokeWidth={1.75} aria-hidden />
      )}
    </Button>
  );
}

/** 消息下方的一行:复制 + 时间,悬停(或触屏)时显示。`persistentTime` 时时间排在复制右边并一直显示,只有复制悬停才出现。 */
function MessageMeta({
  at,
  text,
  align,
  persistentTime = false,
  actions,
  trailing,
}: {
  readonly at: string;
  readonly text: string;
  readonly align: "start" | "end";
  readonly persistentTime?: boolean;
  /** 复制旁边的其他按钮(编辑、重新生成、分支),和复制一样悬停才出现。 */
  readonly actions?: ReactNode;
  /** 行最右边一直显示的说明(这个回合用掉的 credits)。 */
  readonly trailing?: ReactNode;
}) {
  const { formatDateTime, formatTimestamp } = useDateTimeFormat();
  const today = useContext(TodayContext) ?? undefined;
  const timeEl = (
    <time className={styles.metaTime} dateTime={at} title={formatDateTime(at)}>
      {formatTimestamp(at, today)}
    </time>
  );
  return (
    <div
      className={styles.meta}
      data-align={align}
      data-persistent-time={persistentTime || undefined}
      data-trailing={trailing === undefined ? undefined : true}
    >
      {!persistentTime && align === "end" && timeEl}
      {align === "end" && actions}
      {text !== "" && <CopyButton text={text} />}
      {align === "start" && actions}
      {(persistentTime || align === "start") && timeEl}
      {trailing !== undefined && <span className={styles.metaTrailing}>{trailing}</span>}
    </div>
  );
}

// 用户消息:右对齐、带尾巴的气泡;很长的先收起(带渐隐);下面一行是复制(悬停显示)和时间(一直显示)
const UserRow = memo(function UserRow({
  item,
  rewindable,
  steered,
  planMode,
}: {
  readonly item: TurnItem;
  readonly rewindable: boolean;
  readonly steered: boolean;
  readonly planMode: boolean;
}) {
  const { t } = useTranslation();
  const bubbleStyle = useBubbleStyle();
  const { onExpand } = useContext(ActionsContext);
  const rewind = useContext(RewindContext);
  const { ref, tallEnough } = useTallEnoughToFold<HTMLDivElement>();
  const [expanded, setExpanded] = useState(false);
  const findQuery = useContext(FindQueryContext);
  const canEdit = rewindable && rewind !== null;
  const blocked = rewind?.blocked ?? null;
  // 查找词命中了就先不收起,命中的地方才看得见(这时也不显示"展开/收起")
  const findOpened = tallEnough && !expanded && hasOccurrence(item.text, findQuery);
  const folded = tallEnough && !expanded && !findOpened;
  const hasMedia = item.attachments !== undefined && item.attachments.length > 0;
  // 只有图片:不画气泡,图片直接靠右
  const bare = hasMedia && item.text === "";
  const toggle = (
    <Button
      variant="ghost"
      size="xs"
      className={styles.userToggle}
      aria-expanded={expanded}
      onClick={() => {
        if (!expanded) onExpand();
        setExpanded(!expanded);
      }}
    >
      {expanded ? t("timeline.showLess") : t("timeline.showMore")}
    </Button>
  );
  return (
    <div className={styles.user}>
      {steered && (
        <span className={styles.userSteered} data-steered-label>
          <CornerDownRight size={12} strokeWidth={1.75} aria-hidden />
          {t("timeline.steered")}
        </span>
      )}
      {planMode && (
        <span className={styles.userPlan} data-plan-label>
          <ListChecks size={12} strokeWidth={1.75} aria-hidden />
          {t("plan.mode")}
        </span>
      )}
      <div
        className={`${bubbleStyles.bubble} ${styles.userBubble} selectable`}
        data-user-bubble
        data-bubble-style={bubbleStyle}
        data-media={hasMedia || undefined}
        data-bare={bare || undefined}
      >
        {hasMedia && (
          <AttachmentThumbs attachments={item.attachments ?? []} align={bare ? "end" : "start"} />
        )}
        {item.text !== "" && (
          <div className={folded ? styles.userFolded : undefined}>
            <div ref={ref} className={styles.userText} data-find-text data-find-item={item.id}>
              <UserText text={item.text} />
            </div>
          </div>
        )}
        {tallEnough && !findOpened && <div className={styles.userFooter}>{toggle}</div>}
      </div>
      <MessageMeta
        at={item.updatedAt}
        text={item.text}
        align="end"
        persistentTime
        actions={
          <>
            {canEdit && (
              <Button
                variant="ghost"
                size="xs"
                icon
                aria-label={t("timeline.edit")}
                title={blocked ?? t("timeline.edit")}
                disabled={blocked !== null}
                onClick={() => rewind?.beginEdit(item)}
              >
                <Pencil size={13} strokeWidth={1.75} aria-hidden />
              </Button>
            )}
            <SavePromptButton text={item.text} />
          </>
        }
      />
    </div>
  );
});

// 助手消息:不加气泡,直接铺在内容列里;回合最后一条回复、回合结束后下面带复制和时间
const AssistantRow = memo(function AssistantRow({
  item,
  meta,
  rewindable,
  checkpoint,
}: {
  readonly item: TurnItem;
  readonly meta: boolean;
  readonly rewindable: boolean;
  /** 该回合的 git 改动统计;渲染在回复文字和复制/时间工具行之间(工具行悬停才出现)。 */
  readonly checkpoint?: Checkpoint | undefined;
}) {
  const { t, i18n } = useTranslation();
  const rewind = useContext(RewindContext);
  const planAction = useContext(PlanActionContext);
  const credits = useContext(CreditsContext)[item.runId];
  const creditsText = meta && credits !== undefined ? formatCredits(credits, i18n.language) : null;
  const fork = rewind?.fork ?? null;
  const streaming = item.status === "running";
  const text = useThrottledValue(item.text, STREAM_THROTTLE_MS, streaming);
  const images = item.attachments ?? [];
  return (
    <div className={`${styles.assistant} selectable`} data-status={item.status}>
      {images.length > 0 && <AttachmentThumbs attachments={images} size="large" />}
      {text !== "" && (
        <div data-find-text data-find-item={item.id}>
          <RichText text={text} streaming={streaming} streamingId={item.id} />
        </div>
      )}
      {checkpoint !== undefined && (
        <div className={styles.assistantCheckpoint}>
          <CheckpointRow checkpoint={checkpoint} />
        </div>
      )}
      {meta && (
        <MessageMeta
          at={item.updatedAt}
          text={item.text}
          align="start"
          {...(creditsText === null
            ? {}
            : {
                trailing: (
                  <span
                    title={t("timeline.turnCredits", { credits: creditsText })}
                    data-turn-credits
                  >
                    {creditsText}
                  </span>
                ),
              })}
          actions={
            rewindable &&
            rewind !== null && (
              <>
                <RewindButton runId={item.runId} kind="regenerate" />
                {fork !== null && (
                  <Button
                    variant="ghost"
                    size="xs"
                    icon
                    aria-label={t("timeline.fork")}
                    title={t("timeline.fork")}
                    onClick={() => fork({ through: item.runId })}
                  >
                    <GitBranch size={13} strokeWidth={1.75} aria-hidden />
                  </Button>
                )}
              </>
            )
          }
        />
      )}
      {meta && planAction?.runId === item.runId && (
        <div className={styles.runActions}>
          <Button
            size="sm"
            title={t("plan.implementTitle")}
            data-implement-plan
            onClick={planAction.implement}
          >
            <ListChecks size={14} strokeWidth={1.75} aria-hidden />
            {t("plan.implement")}
          </Button>
        </div>
      )}
    </div>
  );
});

/**
 * 工作记录里的一行:24px 高,左边 16px 图标(占 24px 宽,和下方缩进的
 * 详情对齐),标题单行截断,右边放状态/展开箭头。能展开的是整行按钮。
 */
function WorkLine({
  icon,
  label,
  trailing,
  onToggle,
  expanded,
  failed = false,
  shine = false,
  wrap = false,
  tooltip,
}: {
  readonly icon: ReactNode;
  readonly label: ReactNode;
  readonly trailing?: ReactNode;
  readonly onToggle?: (() => void) | undefined;
  readonly expanded?: boolean;
  readonly failed?: boolean;
  readonly shine?: boolean;
  readonly wrap?: boolean;
  readonly tooltip?: string | undefined;
}) {
  const content = (
    <>
      <span className={styles.workIcon} aria-hidden>
        {icon}
      </span>
      <span
        className={`${styles.workLabel} ${shine ? styles.shine : ""}`}
        data-wrap={wrap ? "" : undefined}
        title={tooltip}
      >
        {label}
      </span>
      {trailing}
    </>
  );
  return onToggle === undefined ? (
    <div className={styles.workLine} data-failed={failed ? "" : undefined}>
      {content}
    </div>
  ) : (
    <button
      type="button"
      className={styles.workLine}
      data-failed={failed ? "" : undefined}
      aria-expanded={expanded}
      onClick={onToggle}
    >
      {content}
    </button>
  );
}

const Chevron = ({ expanded }: { readonly expanded: boolean }) => (
  <ChevronRight
    size={13}
    strokeWidth={1.75}
    className={styles.chevron}
    data-expanded={expanded ? "" : undefined}
    aria-hidden
  />
);

function FailedMark() {
  const { t } = useTranslation();
  return (
    <span className={styles.failedMark} role="img" aria-label={t("timeline.toolFailed")}>
      <X size={13} strokeWidth={2} aria-hidden />
    </span>
  );
}

function ReasoningBody({ item }: { readonly item: TurnItem }) {
  const running = item.status === "running";
  const text = useThrottledValue(item.text, STREAM_THROTTLE_MS, running);
  const { ref, onScroll } = useFollowBottom<HTMLDivElement>(running, text);
  return (
    <div ref={ref} onScroll={onScroll} className={`${styles.workDetails} selectable`}>
      <RichText text={text} streaming={running} streamingId={item.id} />
    </div>
  );
}

/** 改了多少行:+3 −1。 */
function DiffStat({
  additions,
  deletions,
}: {
  readonly additions: number;
  readonly deletions: number;
}) {
  return (
    <span className={styles.diffStat}>
      <span className={styles.add}>+{additions}</span>
      <span className={styles.del}>−{deletions}</span>
    </span>
  );
}

/** 用户消息的文字:输入框插入的 `@相对路径` 可以点开(右侧面板);拼起来和原文一字不差(查找、复制照旧)。 */
function UserText({ text }: { readonly text: string }) {
  const links = useContext(FileLinkContext);
  if (links === null || !text.includes("@")) return text;
  return mentionSegments(text).map((segment, index) =>
    segment.type === "text" ? (
      // eslint-disable-next-line react/no-array-index-key
      <Fragment key={index}>{segment.text}</Fragment>
    ) : (
      // eslint-disable-next-line react/no-array-index-key
      <FileLink key={index} target={{ path: segment.path, line: null }}>
        {segment.text}
      </FileLink>
    ),
  );
}

/** 读、改文件的工具行:标题里的路径在右侧面板打开(行末的按钮,悬停时出现)。 */
const OPENABLE_TOOL_KINDS = new Set(["read", "edit"]);

/** 一次工具调用;有详情(命令、输出、diff)的点开看,详情展开时才去取。 */
const ToolEntry = memo(function ToolEntry({
  item,
  shine = item.status === "running",
}: {
  readonly item: TurnItem;
  readonly shine?: boolean;
}) {
  const { t } = useTranslation();
  const { onExpand } = useContext(ActionsContext);
  const links = useContext(FileLinkContext);
  const [expanded, setExpanded] = useState(false);
  const Icon = entryIcon(item);
  const failed = item.status === "failed";
  const detail = item.tool?.detail;
  const file =
    links === null || !OPENABLE_TOOL_KINDS.has(item.tool?.kind ?? "")
      ? null
      : toolTarget(item.text, links.cwd);
  return (
    <div>
      <div className={styles.toolLine}>
        <WorkLine
          icon={<Icon size={15} strokeWidth={1.75} />}
          label={item.text}
          tooltip={item.text}
          failed={failed}
          shine={shine}
          expanded={expanded}
          onToggle={
            detail === undefined
              ? undefined
              : () => {
                  if (!expanded) onExpand();
                  setExpanded(!expanded);
                }
          }
          trailing={
            <>
              {detail?.additions !== undefined && (
                <DiffStat additions={detail.additions} deletions={detail.deletions ?? 0} />
              )}
              {failed && <FailedMark />}
              {detail !== undefined && <Chevron expanded={expanded} />}
            </>
          }
        />
        {file !== null && links !== null && (
          <Button
            variant="ghost"
            size="xs"
            icon
            className={styles.toolOpen}
            aria-label={t("fileView.open", { path: file.path })}
            title={t("fileView.open", { path: file.path })}
            data-tool-open-file={file.path}
            onClick={() => links.open(file)}
          >
            <FileText size={13} strokeWidth={1.75} aria-hidden />
          </Button>
        )}
      </div>
      {expanded && (
        <div className={styles.toolDetails}>
          <ToolDetailView item={item} />
        </div>
      )}
    </div>
  );
});

/** 一段思考:一行预览(第一句或最后一个小标题),点开看全文。 */
const ReasoningEntry = memo(function ReasoningEntry({ item }: { readonly item: TurnItem }) {
  const { t } = useTranslation();
  const { onExpand } = useContext(ActionsContext);
  const [expanded, setExpanded] = useState(false);
  const running = item.status === "running";
  const preview = thoughtPreview(item.text);
  const status = running ? t("timeline.thinking") : t("timeline.thought");
  const hasText = item.text.trim() !== "";
  return (
    <div>
      <WorkLine
        icon={<Brain size={15} strokeWidth={1.75} />}
        label={expanded || preview === "" ? status : preview}
        shine={running && (expanded || preview === "")}
        expanded={expanded}
        onToggle={
          hasText
            ? () => {
                if (!expanded) onExpand();
                setExpanded(!expanded);
              }
            : undefined
        }
        trailing={hasText ? <Chevron expanded={expanded} /> : null}
      />
      {expanded && <ReasoningBody item={item} />}
    </div>
  );
});

function WorkEntry({ item }: { readonly item: TurnItem }) {
  return item.type === "reasoning" ? <ReasoningEntry item={item} /> : <ToolEntry item={item} />;
}

/** 展开的工作组:逐项列出,最多这么高、内部滚动;进行中时跟着新增项滚到底。 */
function WorkList({
  entries,
  live,
}: {
  readonly entries: ReadonlyArray<TurnItem>;
  readonly live: boolean;
}) {
  const { ref, onScroll } = useFollowBottom<HTMLDivElement>(live, entries.length);
  return (
    <div ref={ref} onScroll={onScroll} className={styles.workList}>
      {entries.map((entry) => (
        <WorkEntry key={entry.id} item={entry} />
      ))}
    </div>
  );
}

function useWorkSummary(entries: ReadonlyArray<TurnItem>): string {
  const { t, i18n } = useTranslation();
  const summary = summarizeWork(entries);
  if (summary.clauses.length === 0)
    return summary.thoughts > 1
      ? t("timeline.thoughtTimes", { count: summary.thoughts })
      : t("timeline.thought");
  const labels = summary.clauses.map(({ action, count }) =>
    t(`timeline.tool.${action}`, { count }),
  );
  if (summary.others > 0) labels.push(t("timeline.tool.others", { count: summary.others }));
  const sentence = labels.map((label, index) =>
    index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1),
  );
  return new Intl.ListFormat(i18n.language, {
    type: "conjunction",
    style: t("timeline.listStyle") === "narrow" ? "narrow" : "long",
  }).format(sentence);
}

/** 不在末尾的工作组:一项就直接显示它,多项显示一句摘要,点开逐项列出。 */
function WorkGroupSummary({ row }: { readonly row: Extract<TimelineRow, { kind: "work" }> }) {
  const { toggleGroup, onExpand } = useContext(ActionsContext);
  const summary = useWorkSummary(row.entries);
  const only = row.entries.length === 1 ? row.entries[0]! : undefined;
  if (only !== undefined) return <WorkEntry item={only} />;
  const tools = row.entries.filter((entry) => entry.type === "tool_call");
  const actions = new Set(tools.map(toolAction));
  const Icon = tools.length === 0 ? Brain : actions.size === 1 ? entryIcon(tools[0]!) : Layers;
  const failed = tools.at(-1)?.status === "failed";
  return (
    <div>
      <WorkLine
        icon={<Icon size={15} strokeWidth={1.75} />}
        label={summary}
        failed={failed}
        expanded={row.expanded}
        onToggle={() => {
          if (!row.expanded) onExpand();
          toggleGroup(row.groupId);
        }}
        trailing={
          <>
            {failed && <FailedMark />}
            <Chevron expanded={row.expanded} />
          </>
        }
      />
      {row.expanded && <WorkList entries={row.entries} live={false} />}
    </div>
  );
}

/**
 * 进行中回合末尾的工作组:只显示正在做的那一项,带扫光;
 * 组里有思考时上面多一行"在想什么"的预览。点开逐项列出。
 */
function LiveWork({ row }: { readonly row: Extract<TimelineRow, { kind: "work" }> }) {
  const { t } = useTranslation();
  const { toggleGroup, onExpand } = useContext(ActionsContext);
  const latest = row.entries.findLast((entry) => entry.status === "running") ?? row.entries.at(-1)!;
  const thought = row.entries.findLast(
    (entry) => entry.type === "reasoning" && entry.text.trim() !== "",
  );
  const thoughtLine = thought === undefined || row.expanded ? "" : thoughtPreview(thought.text);
  const Icon = entryIcon(latest);
  const failed = latest.status === "failed";
  const label =
    latest.type === "reasoning"
      ? latest.status === "running"
        ? t("timeline.thinking")
        : t("timeline.thought")
      : latest.text;
  const toggle = () => {
    if (!row.expanded) onExpand();
    toggleGroup(row.groupId);
  };
  // 只有一次工具调用:直接是这一行,点开就是它的详情
  if (row.entries.length === 1 && latest.type === "tool_call")
    return <ToolEntry item={latest} shine={row.active} />;
  return (
    <div>
      {thoughtLine !== "" && (
        <WorkLine
          icon={<Brain size={15} strokeWidth={1.75} />}
          label={thoughtLine}
          wrap
          expanded={row.expanded}
          onToggle={toggle}
        />
      )}
      <WorkLine
        icon={<Icon size={15} strokeWidth={1.75} />}
        label={label}
        tooltip={latest.type === "tool_call" ? latest.text : undefined}
        shine={row.active}
        failed={failed}
        expanded={row.expanded}
        onToggle={toggle}
        trailing={
          <>
            {failed && <FailedMark />}
            {row.entries.length > 1 && <Chevron expanded={row.expanded} />}
          </>
        }
      />
      {row.expanded && <WorkList entries={row.entries} live />}
    </div>
  );
}

// 秒表只在这个小组件里 tick,不会带着整条时间线重渲染。
function WorkingTimer({ since }: { readonly since: string | null }) {
  const { t } = useTranslation();
  const [start] = useState(() => (since === null ? Date.now() : Date.parse(since)));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <>{t("timeline.workingFor", { time: formatDuration(now - start) })}</>;
}

/** 回合的标题行:进行中是"已工作 12s",结束后是同一位置的"工作了 1m 03s ›",下面一条细线。 */
function WorkingHeader({ startedAt }: { readonly startedAt: string | null }) {
  return (
    <div className={styles.turnHeader} role="status">
      <span className={styles.turnLabel}>
        <WorkingTimer since={startedAt} />
      </span>
    </div>
  );
}

function FoldHeader({ row }: { readonly row: Extract<TimelineRow, { kind: "fold" }> }) {
  const { t } = useTranslation();
  const { toggleRun, onExpand } = useContext(ActionsContext);
  const { formatDateTime, formatTimestamp } = useDateTimeFormat();
  const today = useContext(TodayContext) ?? undefined;
  return (
    <div className={styles.turnHeader}>
      <button
        type="button"
        className={styles.foldButton}
        aria-expanded={row.expanded}
        onClick={() => {
          if (!row.expanded) onExpand();
          toggleRun(row.runId);
        }}
      >
        {row.durationMs === null
          ? t("timeline.worked")
          : t("timeline.workedFor", { time: formatDuration(row.durationMs) })}
        <Chevron expanded={row.expanded} />
      </button>
      {row.startedAt !== null && (
        <time
          className={styles.turnTime}
          dateTime={row.startedAt}
          title={formatDateTime(row.startedAt)}
        >
          {formatTimestamp(row.startedAt, today)}
        </time>
      )}
    </div>
  );
}

// 末尾什么都没在动(还没开始输出、两步之间)时的"思考中",带扫光;
// run 还在 starting(建工作区、启动或接回 Provider 会话)时换成 Provider 图标加"正在启动 xx"
function ThinkingRow({ starting }: { readonly starting: boolean }) {
  const { t } = useTranslation();
  const agentId = useContext(ThreadAgentContext);
  const list = useAgents();
  if (starting && agentId !== null) {
    const found = list?.agents.find((candidate) => candidate.id === agentId);
    const agent = found ?? { id: agentId, name: agentId, command: [] };
    return (
      <WorkLine
        icon={<ProviderIcon agent={agent} />}
        label={t("timeline.startingAgent", { name: agent.name })}
        shine
      />
    );
  }
  return (
    <WorkLine icon={<Brain size={15} strokeWidth={1.75} />} label={t("timeline.thinking")} shine />
  );
}
function Notice({ text }: { readonly text: string }) {
  return <div className={styles.notice}>{text}</div>;
}

/** 被停止或失败的回合:"已停止"提示,由用户消息开启的回合下面带"重试"。 */
function RunNote({ row }: { readonly row: Extract<TimelineRow, { kind: "run-note" }> }) {
  const { t } = useTranslation();
  const rewind = useContext(RewindContext);
  const retry = row.rewindable && rewind !== null;
  return (
    <>
      {row.status === "interrupted" && <Notice text={t("timeline.stopped")} />}
      {retry && (
        <div className={styles.runActions}>
          <RewindButton runId={row.runId} kind="retry" />
        </div>
      )}
    </>
  );
}

/** 分支出来的线程:复制过来的历史到这里为止;源线程还在就能点过去。 */
function ForkOriginRow({ fork }: { readonly fork: ThreadFork }) {
  const { t } = useTranslation();
  const { openForkSource } = useContext(ActionsContext);
  const label = t("timeline.forkedFrom", { title: fork.title });
  return (
    <div className={styles.notice}>
      {openForkSource === null ? (
        <span className={styles.forkOrigin}>
          <GitBranch size={12} strokeWidth={1.75} aria-hidden />
          {label}
        </span>
      ) : (
        <button type="button" className={styles.forkOrigin} onClick={openForkSource}>
          <GitBranch size={12} strokeWidth={1.75} aria-hidden />
          {label}
        </button>
      )}
    </div>
  );
}

const CheckpointRow = memo(function CheckpointRow({
  checkpoint,
}: {
  readonly checkpoint: Checkpoint;
}) {
  const { t } = useTranslation();
  const { openDiff } = useContext(ActionsContext);
  const additions = checkpoint.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = checkpoint.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <Button size="sm" className={styles.checkpoint} onClick={() => openDiff(checkpoint.runId)}>
      <FileDiff size={14} strokeWidth={1.75} aria-hidden />
      {t("timeline.fileCount", { count: checkpoint.files.length })}
      <span className={styles.add}>+{additions}</span>
      <span className={styles.del}>−{deletions}</span>
      <ChevronRight size={14} strokeWidth={1.75} aria-hidden />
    </Button>
  );
});

const PlainItem = memo(function PlainItem({ item }: { readonly item: TurnItem }) {
  switch (item.type) {
    case "error":
      return (
        <div className={`${styles.error} selectable`}>
          <CircleAlert size={15} strokeWidth={1.75} aria-hidden />
          <span>{itemText(item)}</span>
        </div>
      );
    case "compaction":
      return <CompactionRow item={item} />;
    default:
      return <Notice text={itemText(item)} />;
  }
});

function PlanChecklistRow({ row }: { readonly row: Extract<TimelineRow, { kind: "plan" }> }) {
  const { onExpand } = useContext(ActionsContext);
  return (
    <PlanChecklist item={row.item} latest={row.latest} active={row.active} onExpand={onExpand} />
  );
}

function ProposedPlanRow({ item }: { readonly item: TurnItem }) {
  const { onExpand } = useContext(ActionsContext);
  return <PlanRow item={item} onExpand={onExpand} />;
}

function RowContent({ row }: { readonly row: TimelineRow }) {
  switch (row.kind) {
    case "user":
      return (
        <UserRow
          item={row.item}
          rewindable={row.rewindable}
          steered={row.steered}
          planMode={row.planMode}
        />
      );
    case "assistant":
      return (
        <AssistantRow
          item={row.item}
          meta={row.meta}
          rewindable={row.rewindable}
          checkpoint={row.checkpoint}
        />
      );
    case "working":
      return <WorkingHeader startedAt={row.startedAt} />;
    case "fold":
      return <FoldHeader row={row} />;
    case "work":
      return row.live ? <LiveWork row={row} /> : <WorkGroupSummary row={row} />;
    case "thinking":
      return <ThinkingRow starting={row.starting} />;
    case "item":
      return <PlainItem item={row.item} />;
    case "plan":
      return <PlanChecklistRow row={row} />;
    case "proposed-plan":
      return <ProposedPlanRow item={row.item} />;
    case "handoff":
      return <HandoffRow item={row.item} from={row.from} to={row.to} />;
    case "model-switch":
      return <ModelSwitchRow from={row.from} to={row.to} />;
    case "responder":
      return <ResponderRow responder={row.responder} />;
    case "checkpoint":
      return <CheckpointRow checkpoint={row.checkpoint} />;
    case "run-note":
      return <RunNote row={row} />;
    case "fork-origin":
      return <ForkOriginRow fork={row.fork} />;
  }
}

const isWorkLog = (row: TimelineRow | undefined) =>
  row?.kind === "work" || row?.kind === "thinking";

const toggled = (set: ReadonlySet<string>, id: string) => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

/**
 * 一轮(从一条用户消息到下一条之前)。流式输出时只有末尾那轮的行在变:行按值比较(`sameRows`),
 * 没变的轮次整块跳过重渲染。`initialKeys` 是同一个可变集合,按引用传。
 */
const TurnBlock = memo(
  function TurnBlock({
    turn,
    anchored,
    initialKeys,
  }: {
    readonly turn: TimelineTurn;
    readonly anchored: boolean;
    readonly initialKeys: ReadonlySet<string>;
  }) {
    return (
      <div
        className={styles.turn}
        data-turn-key={turn.key}
        data-outline-id={
          turn.startsWithUser && turn.rows[0]!.kind === "user" ? turn.rows[0]!.item.id : undefined
        }
        data-anchored={anchored ? "" : undefined}
      >
        {turn.rows.map((row, index) => (
          <FadeIn key={row.key} className={styles.row} animate={!initialKeys.has(row.key)}>
            <div
              data-kind={row.kind}
              data-meta={row.kind === "assistant" && row.meta ? "" : undefined}
              data-continues={isWorkLog(row) && isWorkLog(turn.rows[index + 1]) ? "" : undefined}
              className={styles.rowBody}
            >
              <RowContent row={row} />
            </div>
          </FadeIn>
        ))}
      </div>
    );
  },
  (previous, next) =>
    previous.anchored === next.anchored &&
    previous.initialKeys === next.initialKeys &&
    previous.turn.key === next.turn.key &&
    previous.turn.startsWithUser === next.turn.startsWithUser &&
    sameRows(previous.turn.rows, next.turn.rows),
);

interface TimelineProps {
  readonly items: ReadonlyArray<TurnItem>;
  readonly runs: ReadonlyArray<Run>;
  readonly checkpoints: ReadonlyArray<Checkpoint>;
  /** 线程当前的 Provider(agent id);不知道时传 null,starting 阶段退回"思考中"。 */
  readonly agentId: string | null;
  readonly onOpenDiff: (runId: string) => void;
  /** 线程是从别的线程分支出来的。 */
  readonly forkedFrom?: ThreadFork | undefined;
  /** 打开分支的源线程;源线程已经没了时为 null。 */
  readonly onOpenForkSource?: (() => void) | null;
  /** 回退和分支的入口;不给就不显示(只读)。 */
  readonly rewind?: TimelineRewind | null;
  /** 对话内查找:开着时右上角浮出查找栏;`focusRequest` 每次 ⌘F 加一(重新聚焦)。 */
  readonly find?: {
    readonly open: boolean;
    readonly focusRequest: number;
    readonly onClose: () => void;
  } | null;
  /** 长对话分页:还没加载条目的早期 run(带目录摘要)。 */
  readonly olderRuns?: ReadonlyArray<RunDigest>;
  /** 加载早期 run 的条目(见 threadStore 的 loadRuns)。 */
  readonly loadRuns?: (runIds: ReadonlyArray<string>) => Promise<void>;
  /** 服务端的对话内查找(没挂上的部分也找得到);不给时只在挂着的内容里找。 */
  readonly search?: ((query: string) => Promise<ThreadSearchResult>) | null;
  /** "按计划实施"(计划模式下最后一轮正常结束时);引用要稳定。 */
  readonly planAction?: TimelinePlanAction | null;
  /** 时间线外面(对话详情卡片)要跳到某一轮时用:挂载期间填入导航方法。 */
  readonly navigationRef?: RefObject<TimelineNavigation | null>;
  /** 每个回合用掉的点数(`ThreadStats.credits.byRun`);引用要稳定。 */
  readonly creditsByRun?: Readonly<Record<string, ReadonlyArray<CreditAmount>>>;
}

/** 从时间线外面跳转。 */
export interface TimelineNavigation {
  /** 展开这一轮并跳到它的开头(用户消息);没有用户消息的轮次(agent 自发回合)不动。 */
  readonly jumpToRun: (runId: string) => void;
}

const NO_OLDER_RUNS: ReadonlyArray<RunDigest> = [];
const NO_CREDITS: Readonly<Record<string, ReadonlyArray<CreditAmount>>> = {};
const loadNothing = (): Promise<void> => Promise.resolve();
// 离挂着的那段的顶/底还剩这么远(约两三屏)就接着挂下一批
const EDGE_MARGIN_PX = 1500;

/** 往上/往下挂下一批时要先从服务端取条目:取的过程中、取失败时在那一头显示一行。 */
type Growth = { readonly direction: "up" | "down"; readonly status: "loading" | "error" };

function HistoryStatus({
  status,
  onRetry,
}: {
  readonly status: Growth["status"];
  readonly onRetry: () => void;
}) {
  const { t } = useTranslation();
  return status === "loading" ? (
    <div className={styles.historyStatus} role="status">
      <WorkLine
        icon={<Layers size={15} strokeWidth={1.75} />}
        label={t("timeline.loadingHistory")}
        shine
      />
    </div>
  ) : (
    <div className={styles.historyStatus}>
      <span className={styles.notice}>{t("timeline.loadHistoryFailed")}</span>
      <Button variant="ghost" size="xs" onClick={onRetry}>
        <RotateCcw size={13} strokeWidth={1.75} aria-hidden />
        {t("timeline.retry")}
      </Button>
    </div>
  );
}

/** 从对话目录跳过来:用户气泡闪一下(重新触发动画要先去掉属性、强制回流)。 */
function flashTurn(turn: HTMLElement) {
  const bubble = turn.querySelector<HTMLElement>("[data-user-bubble]");
  if (bubble === null) return;
  bubble.removeAttribute("data-flash");
  void bubble.offsetWidth;
  bubble.setAttribute("data-flash", "");
  bubble.addEventListener("animationend", () => bubble.removeAttribute("data-flash"), {
    once: true,
  });
}

const turnSelector = (outlineId: string) => `[data-outline-id="${CSS.escape(outlineId)}"]`;

export function Timeline({
  items,
  runs,
  checkpoints,
  agentId,
  onOpenDiff,
  forkedFrom,
  onOpenForkSource = null,
  rewind = null,
  find = null,
  olderRuns = NO_OLDER_RUNS,
  loadRuns = loadNothing,
  search = null,
  planAction = null,
  navigationRef,
  creditsByRun = NO_CREDITS,
}: TimelineProps) {
  const { t } = useTranslation();
  const today = useToday();
  // 长对话只挂一段连续的 run(见 timelineWindow):往上/往下翻到边上按批扩展,跳到远处整段换掉
  const list = useMemo(() => windowRuns(runs, items, olderRuns), [runs, items, olderRuns]);
  const [runWindow, setRunWindow] = useState<RunWindow | null>(() => initialWindow(list));
  const resolved = resolveWindow(runWindow, list);
  // 第一次有了 run、窗口的边被回退删掉、挂到了最后一个 run:把规整后的窗口记下来
  if (
    resolved !== null &&
    (resolved.window.lo !== runWindow?.lo || resolved.window.hi !== runWindow?.hi)
  )
    setRunWindow(resolved.window);
  const lo = resolved?.window.lo ?? null;
  const hi = resolved?.window.hi ?? null;
  const atHistoryStart = resolved === null || resolved.start === 0;
  // 挂着的那段没到对话末尾(跳到了早期回合):不跟随到底部
  const detached = hi !== null;
  const viewPrefs = useThreadViewPrefs();
  const { scrollRef, contentRef, away, scrollToEnd, release, jumpTo } = useFollowEnd<
    HTMLDivElement,
    HTMLDivElement
  >(detached);
  const contents = useMemo(
    () => windowContents(lo === null ? null : { lo, hi }, list),
    [list, lo, hi],
  );
  const windowItems = useMemo(
    () =>
      contents.runIds.size === list.length
        ? items
        : items.filter((item) => contents.runIds.has(item.runId)),
    [items, contents, list.length],
  );
  const [expandedRuns, setExpandedRuns] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  // 对话内查找:生效中的查找词(防抖后),收起的回合里中间回复有命中的临时展开
  const [findQuery, setFindQuery] = useState("");
  const revealedRuns = useMemo(
    () => runsRevealedByFind({ items: windowItems, runs, query: findQuery }),
    [windowItems, runs, findQuery],
  );
  const shownRuns = useMemo(
    () => (revealedRuns.size === 0 ? expandedRuns : new Set([...expandedRuns, ...revealedRuns])),
    [expandedRuns, revealedRuns],
  );
  const rows = useMemo(
    () =>
      buildTimelineRows({
        items: windowItems,
        runs,
        checkpoints,
        expandedRuns: shownRuns,
        expandedGroups,
        forkedFrom,
        atHistoryStart,
      }),
    [windowItems, runs, checkpoints, shownRuns, expandedGroups, forkedFrom, atHistoryStart],
  );
  const turns = useMemo(() => partitionTimelineTurns(rows), [rows]);
  const outline = useMemo(
    () => buildOutline({ items, runs, checkpoints, olderRuns }),
    [items, runs, checkpoints, olderRuns],
  );
  // 首次渲染时已有的行(打开线程时的历史)不播进场动画,之后新增的才播;展开收起的回合时冒出来的行也不播
  const [initialKeys] = useState(() => new Set(rows.map((row) => row.key)));
  // 查找临时展开的回合冒出来的行同样不播(和 toggleRun 一样提前登记)
  if (revealedRuns.size > 0)
    for (const item of windowItems)
      if (revealedRuns.has(item.runId)) initialKeys.add(item.id).add(`group:${item.id}`);
  // 窗口扩展、跳转、补加载新挂上的 run:它们的行是历史,不播进场动画(挂上之后清掉)
  const quietRuns = useRef(new Set<string>());
  if (quietRuns.current.size > 0)
    for (const row of rows) {
      const runId = rowRunId(row);
      if (runId !== null && quietRuns.current.has(runId)) initialKeys.add(row.key);
    }

  // 动作不依赖 items(否则每个流式 delta 都换一个 context 值,所有用到它的行跟着重渲染):展开回合、查找时从 ref 读最新条目
  const itemsRef = useRef(items);
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);
  // 事件里要读最新的窗口和列表
  const latest = useRef({ list, window: resolved?.window ?? null, outline, contents });
  useLayoutEffect(() => {
    latest.current = { list, window: resolved?.window ?? null, outline, contents };
    for (const runId of quietRuns.current)
      if (contents.runIds.has(runId) && !contents.missing.includes(runId))
        quietRuns.current.delete(runId);
  });
  const moveWindow = useCallback((next: RunWindow) => {
    const { list: current, contents: mounted } = latest.current;
    for (const runId of windowContents(next, current).runIds)
      if (!mounted.runIds.has(runId)) quietRuns.current.add(runId);
    setRunWindow(next);
  }, []);

  // 往上挂的时候画面不动:挂之前记下第一个看得见的轮次离视口顶多远,挂上之后按差值补回来
  // (浏览器自己的 scroll anchoring 已经补过时差值是 0;Safari 没有 scroll anchoring)
  const scrollAnchor = useRef<{ key: string; top: number } | null>(null);
  const captureAnchor = () => {
    const root = scrollRef.current;
    if (root === null) return;
    const top = root.getBoundingClientRect().top;
    for (const turn of root.querySelectorAll<HTMLElement>("[data-turn-key]")) {
      const rect = turn.getBoundingClientRect();
      if (rect.bottom > top) {
        scrollAnchor.current = { key: turn.dataset.turnKey!, top: rect.top };
        return;
      }
    }
  };
  useLayoutEffect(() => {
    const saved = scrollAnchor.current;
    const root = scrollRef.current;
    if (saved === null || root === null) return;
    scrollAnchor.current = null;
    const turn = root.querySelector<HTMLElement>(`[data-turn-key="${CSS.escape(saved.key)}"]`);
    if (turn === null) return;
    const delta = turn.getBoundingClientRect().top - saved.top;
    if (Math.abs(delta) > 0.5) root.scrollTop += delta;
  });

  const [growth, setGrowth] = useState<Growth | null>(null);
  // 重试:清掉失败状态,下面的 effect 重新检查要不要接着挂、补加载
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => {
    setGrowth(null);
    setAttempt((count) => count + 1);
  }, []);
  const growing = useRef(false);
  const grow = useEffectEvent(async (direction: "up" | "down") => {
    const current = resolved?.window;
    if (current === undefined || growing.current) return;
    const next = direction === "up" ? extendUp(current, list) : extendDown(current, list);
    if (next === current) return;
    const { missing } = windowContents(next, list);
    growing.current = true;
    try {
      if (missing.length > 0) {
        setGrowth({ direction, status: "loading" });
        // 离窗口近的先取(服务端按顺序累计到上限)
        await loadRuns(direction === "up" ? missing.toReversed() : missing);
      }
      setGrowth(null);
    } catch {
      setGrowth({ direction, status: "error" });
      return;
    } finally {
      growing.current = false;
    }
    if (direction === "up") captureAnchor();
    moveWindow(next);
  });
  const topSentinel = useRef<HTMLDivElement>(null);
  const bottomSentinel = useRef<HTMLDivElement>(null);
  const checkEdges = useEffectEvent(() => {
    const root = scrollRef.current;
    if (root === null || resolved === null || growing.current || growth?.status === "error") return;
    const box = root.getBoundingClientRect();
    const top = topSentinel.current?.getBoundingClientRect();
    if (top !== undefined && resolved.start > 0 && top.bottom > box.top - EDGE_MARGIN_PX) {
      void grow("up");
      return;
    }
    const bottom = bottomSentinel.current?.getBoundingClientRect();
    if (bottom !== undefined && detached && bottom.top < box.bottom + EDGE_MARGIN_PX)
      void grow("down");
  });
  useEffect(() => {
    const root = scrollRef.current;
    if (root === null) return;
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) checkEdges();
      },
      { root, rootMargin: `${EDGE_MARGIN_PX}px 0px` },
    );
    for (const sentinel of [topSentinel.current, bottomSentinel.current])
      if (sentinel !== null) observer.observe(sentinel);
    return () => observer.disconnect();
  }, [scrollRef, detached]);
  // 挂完一批还贴着边就接着挂(IntersectionObserver 只在进出边界时报)
  useEffect(() => {
    checkEdges();
  }, [lo, hi, list.length, growth, attempt]);
  // 窗口里有还没加载的 run(重连后拿到了新快照):补加载
  const missingKey = contents.missing.join("\0");
  useEffect(() => {
    if (missingKey === "") return;
    const missing = missingKey.split("\0");
    for (const runId of missing) quietRuns.current.add(runId);
    loadRuns(missing).catch(() => setGrowth({ direction: "up", status: "error" }));
  }, [missingKey, loadRuns, attempt]);

  // 回到底部:脱离末尾时先把窗口换回末尾那一批,挂上之后再滚
  const pendingEnd = useRef(false);
  const toEnd = useCallback(() => {
    const { list: current, window } = latest.current;
    if (window === null || window.hi === null) {
      scrollToEnd();
      return;
    }
    const next = initialWindow(current);
    if (next === null) return;
    pendingEnd.current = true;
    moveWindow(next);
  }, [scrollToEnd, moveWindow]);
  useLayoutEffect(() => {
    if (!pendingEnd.current || detached) return;
    pendingEnd.current = false;
    scrollToEnd();
  });

  // 目录跳转:滚到那一轮的顶部,用户气泡闪一下。那一轮还没挂上时先把窗口切过去(要的话先加载),
  // 挂上之后再跳;拖动目录连续跳时只认最后一个
  const pendingJump = useRef<string | null>(null);
  const jump = useCallback(
    (id: string, behavior: "smooth" | "instant") => {
      const turn = scrollRef.current?.querySelector<HTMLElement>(turnSelector(id));
      if (turn != null) {
        pendingJump.current = null;
        jumpTo(turn, behavior);
        flashTurn(turn);
        return;
      }
      const { list: current, window, outline: entries } = latest.current;
      const entry = entries.find((candidate) => candidate.id === id);
      const next = entry === undefined ? null : windowFor(window, current, entry.runId);
      if (next === null) return;
      pendingJump.current = id;
      loadRuns(windowContents(next, current).missing).then(
        () => {
          if (pendingJump.current === id) moveWindow(next);
        },
        () => {
          if (pendingJump.current === id) pendingJump.current = null;
        },
      );
    },
    [scrollRef, jumpTo, loadRuns, moveWindow],
  );
  useLayoutEffect(() => {
    const id = pendingJump.current;
    if (id === null) return;
    const turn = scrollRef.current?.querySelector<HTMLElement>(turnSelector(id));
    if (turn == null) return;
    pendingJump.current = null;
    jumpTo(turn, "instant");
    flashTurn(turn);
  });

  // 关闭查找:清掉查找词;当前命中所在的回合如果是查找临时展开的,保持展开,画面不跳
  const activeFindItem = useRef<string | null>(null);
  const findOpen = find?.open ?? false;
  const settleFind = useEffectEvent(() => {
    const runId = items.find((item) => item.id === activeFindItem.current)?.runId;
    activeFindItem.current = null;
    if (runId !== undefined && revealedRuns.has(runId))
      setExpandedRuns((current) => (current.has(runId) ? current : new Set(current).add(runId)));
    setFindQuery("");
  });
  useEffect(() => {
    if (!findOpen) settleFind();
  }, [findOpen]);
  const onActiveFindItem = useCallback((itemId: string | null) => {
    activeFindItem.current = itemId;
  }, []);
  // 当前命中已经在可见区域里(不被查找栏和底部输入区挡住)就不动,否则居中
  const revealFindMatch = useCallback(
    (range: Range) => {
      const root = scrollRef.current;
      if (root === null) return;
      const rect = range.getBoundingClientRect();
      const box = root.getBoundingClientRect();
      if (
        rect.top >= box.top + FIND_TOP_INSET_PX &&
        rect.bottom <= box.bottom - dockHeight(root) - FIND_BOTTOM_INSET_PX
      )
        return;
      jumpTo(range, "instant", "center");
    },
    [scrollRef, jumpTo],
  );
  // 查找选中了没挂上的命中:把它所在的 run 挂上(和目录跳转同一条路);挂上之后查找栏重新计数时滚过去。
  // 在窗口里但被收起的回合由 runsRevealedByFind 展开
  const revealFindItem = useCallback(
    (itemId: string, runId: string | null) => {
      const { list: current, window } = latest.current;
      const target = runId ?? itemsRef.current.find((item) => item.id === itemId)?.runId;
      const next = target === undefined ? null : windowFor(window, current, target);
      if (next === null || (next.lo === window?.lo && next.hi === window.hi)) return;
      loadRuns(windowContents(next, current).missing).then(
        () => moveWindow(next),
        () => {},
      );
    },
    [loadRuns, moveWindow],
  );
  const ordinalOf = useCallback(
    (itemId: string) => itemsRef.current.find((item) => item.id === itemId)?.ordinal,
    [],
  );
  const remoteFind = useMemo(
    () => (search === null ? null : { search, revealItem: revealFindItem, ordinalOf }),
    [search, revealFindItem, ordinalOf],
  );
  // 把视口高度同步到 CSS 变量,供末轮容器计算一整屏的最小高度
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    const sync = () => el.style.setProperty("--timeline-height", `${el.clientHeight}px`);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => observer.disconnect();
  }, [scrollRef]);
  // 新轮次置顶(策略 B):多轮对话里新发出的轮次(或切进来时正在跑的末轮)撑满一屏,让提问停在顶部、
  // 第一屏内流式输出不抖动,超出第一屏后再由 useFollowEnd 无缝接管贴底跟随;已结束的历史短对话不留白。
  // 回合结束后撤掉最小高度,但不是一刀切:CSS 把 min-height 过渡到 0(见 .turn),回合内容收起造成的
  // 回缩和短对话末尾的留白一起平滑收掉,不会在完成瞬间跳一下,也不会留下多余的滚动。只在挂着对话末尾时才有。
  const [anchoredTurns] = useState(() => new Set<string>());
  const lastTurn = turns.at(-1);
  let lastTurnSettled = false;
  if (!detached && lastTurn !== undefined && turns.length > 1 && lastTurn.startsWithUser) {
    const userRow = lastTurn.rows[0]!;
    const run =
      userRow.kind === "user" ? runs.find((entry) => entry.id === userRow.item.runId) : undefined;
    const active = run !== undefined && isActiveRunStatus(run.status);
    lastTurnSettled = run !== undefined && !active && run.status !== "queued";
    if (!initialKeys.has(userRow.key) || active) anchoredTurns.add(lastTurn.key);
  }
  // 发了新消息(时间线上多了一条用户消息):不管之前翻到哪、展开了什么,都回到底部接着跟随
  const lastUserId = items.findLast((item) => item.type === "user_message")?.id;
  useEffect(() => {
    if (lastUserId !== undefined && !initialKeys.has(lastUserId)) toEnd();
  }, [lastUserId, initialKeys, toEnd]);
  useLayoutEffect(() => {
    if (navigationRef === undefined) return;
    navigationRef.current = {
      jumpToRun: (runId) => {
        const entry = latest.current.outline.find((candidate) => candidate.runId === runId);
        if (entry === undefined) return;
        for (const item of itemsRef.current)
          if (item.runId === runId) initialKeys.add(item.id).add(`group:${item.id}`);
        setExpandedRuns((current) => (current.has(runId) ? current : new Set(current).add(runId)));
        jump(entry.id, "smooth");
      },
    };
    return () => {
      navigationRef.current = null;
    };
  }, [navigationRef, initialKeys, jump]);
  const actions = useMemo<TimelineActions>(
    () => ({
      toggleRun: (runId) => {
        for (const item of itemsRef.current)
          if (item.runId === runId) initialKeys.add(item.id).add(`group:${item.id}`);
        setExpandedRuns((current) => toggled(current, runId));
      },
      toggleGroup: (groupId) => setExpandedGroups((current) => toggled(current, groupId)),
      onExpand: release,
      openDiff: onOpenDiff,
      openForkSource: onOpenForkSource,
    }),
    [initialKeys, release, onOpenDiff, onOpenForkSource],
  );

  return (
    <FindQueryContext.Provider value={findQuery}>
      <RewindContext.Provider value={rewind}>
        <PlanActionContext.Provider value={planAction}>
          <CreditsContext.Provider value={creditsByRun}>
            <ActionsContext.Provider value={actions}>
              <ThreadAgentContext.Provider value={agentId}>
                <div className={styles.root}>
                  <div className={styles.scroll} ref={scrollRef} data-gallery-scope>
                    <div className={styles.column} data-density="compact" ref={contentRef}>
                      <div ref={topSentinel} className={styles.sentinel} aria-hidden />
                      {growth?.direction === "up" && (
                        <HistoryStatus status={growth.status} onRetry={retry} />
                      )}
                      <TodayContext.Provider value={today}>
                        {turns.map((turn, turnIndex) => (
                          <TurnBlock
                            key={turn.key}
                            turn={turn}
                            anchored={
                              !detached &&
                              turnIndex === turns.length - 1 &&
                              anchoredTurns.has(turn.key) &&
                              !lastTurnSettled
                            }
                            initialKeys={initialKeys}
                          />
                        ))}
                      </TodayContext.Provider>
                      {growth?.direction === "down" && (
                        <HistoryStatus status={growth.status} onRetry={retry} />
                      )}
                      {detached && (
                        <div ref={bottomSentinel} className={styles.sentinel} aria-hidden />
                      )}
                    </div>
                  </div>
                  {viewPrefs.outline && outline.length >= OUTLINE_MIN_ENTRIES && (
                    <OutlineRail
                      entries={outline}
                      side={viewPrefs.outlineSide}
                      scrollRef={scrollRef}
                      onJump={jump}
                      revision={`${lo}\0${hi}\0${turns.length}`}
                    />
                  )}
                  {find?.open === true && (
                    <ThreadFindBar
                      focusRequest={find.focusRequest}
                      onClose={find.onClose}
                      contentRef={contentRef}
                      scrollRef={scrollRef}
                      reveal={revealFindMatch}
                      onQuery={setFindQuery}
                      onActiveItem={onActiveFindItem}
                      remote={remoteFind}
                    />
                  )}
                  {viewPrefs.scrollToBottom && away && (
                    <div className={styles.toBottomWrap}>
                      <FadeIn from="up">
                        <Button
                          icon
                          round
                          className={styles.toBottom}
                          aria-label={t("timeline.scrollToBottom")}
                          title={t("timeline.scrollToBottom")}
                          onClick={toEnd}
                        >
                          <ArrowDown size={15} strokeWidth={1.75} aria-hidden />
                        </Button>
                      </FadeIn>
                    </div>
                  )}
                </div>
              </ThreadAgentContext.Provider>
            </ActionsContext.Provider>
          </CreditsContext.Provider>
        </PlanActionContext.Provider>
      </RewindContext.Provider>
    </FindQueryContext.Provider>
  );
}
