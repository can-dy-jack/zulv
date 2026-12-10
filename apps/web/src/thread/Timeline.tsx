import { isActiveRunStatus, type Checkpoint, type Run, type TurnItem } from "@zulv/contracts";
import { useAgents } from "../agents/agents.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { AttachmentThumbs } from "../composer/AttachmentThumbs.tsx";
import {
  ArrowDown,
  ArrowRightLeft,
  Brain,
  ChevronRight,
  CircleAlert,
  FileDiff,
  FilePen,
  FileText,
  Globe,
  Layers,
  Search,
  Terminal,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "../i18n/index.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { itemText } from "../i18n/messages.ts";
import { RichText } from "../markdown/RichText.tsx";
import styles from "./Timeline.module.css";
import { CompactionRow } from "./CompactionRow.tsx";
import { HandoffRow, ModelSwitchRow, ResponderRow } from "./HandoffRow.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { FadeIn } from "../ui/Motion.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { useFollowBottom } from "./useFollowBottom.ts";
import { useFollowEnd } from "./useFollowEnd.ts";
import { useThrottledValue } from "./useThrottledValue.ts";
import { useTallEnoughToFold } from "./useTallEnoughToFold.ts";
import { ToolDetailView } from "./ToolDetailView.tsx";
import { OutlineRail } from "./OutlineRail.tsx";
import { buildOutline, OUTLINE_MIN_ENTRIES } from "./outline.ts";
import {
  buildTimelineRows,
  formatDuration,
  partitionTimelineTurns,
  summarizeWork,
  thoughtPreview,
  toolAction,
  type TimelineRow,
} from "./timelineRows.ts";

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

// 流式文本最多每 STREAM_THROTTLE_MS 渲染一次 Markdown(和服务端合并输出的间隔一致);结束时立刻补齐
const STREAM_THROTTLE_MS = 50;

interface TimelineActions {
  readonly toggleRun: (runId: string) => void;
  readonly toggleGroup: (groupId: string) => void;
  /** 用户展开了什么:内容在下方长出来,别再贴底(见 useFollowEnd 的 release)。 */
  readonly onExpand: () => void;
  readonly openDiff: (runId: string) => void;
}

/** 线程当前用的 Provider(agent id):run 还在 starting 时,"正在启动 xx"要用它的名字和图标。 */
const ThreadAgentContext = createContext<string | null>(null);

const ActionsContext = createContext<TimelineActions>({
  toggleRun: () => {},
  toggleGroup: () => {},
  onExpand: () => {},
  openDiff: () => {},
});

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

/** 消息下方的一行:复制 + 时间,悬停(或触屏)时显示。`persistentTime` 时时间排在复制右边并一直显示,只有复制悬停才出现。 */
function MessageMeta({
  at,
  text,
  align,
  persistentTime = false,
}: {
  readonly at: string;
  readonly text: string;
  readonly align: "start" | "end";
  readonly persistentTime?: boolean;
}) {
  const { formatDateTime, formatTime } = useDateTimeFormat();
  const timeEl = (
    <time className={styles.metaTime} dateTime={at} title={formatDateTime(at)}>
      {formatTime(at)}
    </time>
  );
  return (
    <div
      className={styles.meta}
      data-align={align}
      data-persistent-time={persistentTime || undefined}
    >
      {!persistentTime && align === "end" && timeEl}
      {text !== "" && <CopyButton text={text} />}
      {(persistentTime || align === "start") && timeEl}
    </div>
  );
}

// 用户消息:右对齐、带尾巴的气泡;很长的先收起(带渐隐);下面一行是复制(悬停显示)和时间(一直显示)
const UserRow = memo(function UserRow({ item }: { readonly item: TurnItem }) {
  const { t } = useTranslation();
  const { onExpand } = useContext(ActionsContext);
  const { ref, tallEnough } = useTallEnoughToFold<HTMLDivElement>();
  const [expanded, setExpanded] = useState(false);
  const folded = tallEnough && !expanded;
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
      <div
        className={`${styles.userBubble} selectable`}
        data-user-bubble
        data-media={hasMedia || undefined}
        data-bare={bare || undefined}
      >
        {hasMedia && (
          <AttachmentThumbs attachments={item.attachments ?? []} align={bare ? "end" : "start"} />
        )}
        {item.text !== "" && (
          <div className={folded ? styles.userFolded : undefined}>
            <div ref={ref} className={styles.userText}>
              {item.text}
            </div>
          </div>
        )}
        {tallEnough && <div className={styles.userFooter}>{toggle}</div>}
      </div>
      <MessageMeta at={item.updatedAt} text={item.text} align="end" persistentTime />
    </div>
  );
});

// 助手消息:不加气泡,直接铺在内容列里;回合最后一条回复、回合结束后下面带复制和时间
const AssistantRow = memo(function AssistantRow({
  item,
  meta,
}: {
  readonly item: TurnItem;
  readonly meta: boolean;
}) {
  const streaming = item.status === "running";
  const text = useThrottledValue(item.text, STREAM_THROTTLE_MS, streaming);
  const images = item.attachments ?? [];
  return (
    <div className={`${styles.assistant} selectable`} data-status={item.status}>
      {images.length > 0 && <AttachmentThumbs attachments={images} size="large" />}
      {text !== "" && <RichText text={text} streaming={streaming} streamingId={item.id} />}
      {meta && <MessageMeta at={item.updatedAt} text={item.text} align="start" />}
    </div>
  );
});

/**
 * 工作记录里的一行(照 Dispatch 的 WorkLogLine):24px 高,左边 16px 图标(占 24px 宽,和下方缩进的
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

/** 一次工具调用;有详情(命令、输出、diff)的点开看,详情展开时才去取。 */
const ToolEntry = memo(function ToolEntry({
  item,
  shine = item.status === "running",
}: {
  readonly item: TurnItem;
  readonly shine?: boolean;
}) {
  const { onExpand } = useContext(ActionsContext);
  const [expanded, setExpanded] = useState(false);
  const Icon = entryIcon(item);
  const failed = item.status === "failed";
  const detail = item.tool?.detail;
  return (
    <div>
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
 * 进行中回合末尾的工作组(照 Dispatch 的 LiveWorkEntryTimelineRow):只显示正在做的那一项,带扫光;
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
  const { formatDateTime, formatTime } = useDateTimeFormat();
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
          {formatTime(row.startedAt)}
        </time>
      )}
    </div>
  );
}

// 照 Dispatch:末尾什么都没在动(还没开始输出、两步之间)时的"思考中",带扫光;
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
      {checkpoint.files.length === 0 ? (
        t("timeline.noChanges")
      ) : (
        <>
          {t("timeline.fileCount", { count: checkpoint.files.length })}
          <span className={styles.add}>+{additions}</span>
          <span className={styles.del}>−{deletions}</span>
        </>
      )}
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

function RowContent({ row }: { readonly row: TimelineRow }) {
  const { t } = useTranslation();
  switch (row.kind) {
    case "user":
      return <UserRow item={row.item} />;
    case "assistant":
      return <AssistantRow item={row.item} meta={row.meta} />;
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
    case "handoff":
      return <HandoffRow item={row.item} from={row.from} to={row.to} />;
    case "model-switch":
      return <ModelSwitchRow from={row.from} to={row.to} />;
    case "responder":
      return <ResponderRow responder={row.responder} />;
    case "checkpoint":
      return <CheckpointRow checkpoint={row.checkpoint} />;
    case "run-note":
      return <Notice text={t("timeline.stopped")} />;
  }
}

const isWorkLog = (row: TimelineRow | undefined) =>
  row?.kind === "work" || row?.kind === "thinking";

const toggled = (set: ReadonlySet<string>, id: string) => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};

interface TimelineProps {
  readonly items: ReadonlyArray<TurnItem>;
  readonly runs: ReadonlyArray<Run>;
  readonly checkpoints: ReadonlyArray<Checkpoint>;
  /** 线程当前的 Provider(agent id);不知道时传 null,starting 阶段退回"思考中"。 */
  readonly agentId: string | null;
  readonly onOpenDiff: (runId: string) => void;
}

export function Timeline({ items, runs, checkpoints, agentId, onOpenDiff }: TimelineProps) {
  const { t } = useTranslation();
  const { scrollRef, contentRef, away, scrollToEnd, release, jumpTo } = useFollowEnd<
    HTMLDivElement,
    HTMLDivElement
  >();
  const [expandedRuns, setExpandedRuns] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedGroups, setExpandedGroups] = useState<ReadonlySet<string>>(() => new Set());
  const rows = useMemo(
    () => buildTimelineRows({ items, runs, checkpoints, expandedRuns, expandedGroups }),
    [items, runs, checkpoints, expandedRuns, expandedGroups],
  );
  const turns = useMemo(() => partitionTimelineTurns(rows), [rows]);
  const outline = useMemo(
    () => buildOutline({ items, runs, checkpoints }),
    [items, runs, checkpoints],
  );
  // 目录跳转:滚到那一轮的顶部,用户气泡闪一下(重新触发动画要先去掉属性、强制回流)
  const jump = useCallback(
    (id: string, behavior: "smooth" | "instant") => {
      const turn = scrollRef.current?.querySelector<HTMLElement>(
        `[data-outline-id="${CSS.escape(id)}"]`,
      );
      if (turn == null) return;
      jumpTo(turn, behavior);
      const bubble = turn.querySelector<HTMLElement>("[data-user-bubble]");
      if (bubble === null) return;
      bubble.removeAttribute("data-flash");
      void bubble.offsetWidth;
      bubble.setAttribute("data-flash", "");
      bubble.addEventListener("animationend", () => bubble.removeAttribute("data-flash"), {
        once: true,
      });
    },
    [scrollRef, jumpTo],
  );
  // 首次渲染时已有的行(打开线程时的历史)不播进场动画,之后新增的才播;展开收起的回合时冒出来的行也不播
  const [initialKeys] = useState(() => new Set(rows.map((row) => row.key)));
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
  // 第一屏内流式输出不抖动,超出第一屏后再由 useFollowEnd 无缝接管贴底跟随;已结束的历史短对话不留白,
  // 跑完的当次轮次锁在集合里避免完成瞬间高度回缩跳动。
  const [anchoredTurns] = useState(() => new Set<string>());
  const lastTurn = turns.at(-1);
  if (lastTurn !== undefined && turns.length > 1 && lastTurn.startsWithUser) {
    const userRow = lastTurn.rows[0]!;
    const active =
      userRow.kind === "user" &&
      runs.some((run) => run.id === userRow.item.runId && isActiveRunStatus(run.status));
    if (!initialKeys.has(userRow.key) || active) anchoredTurns.add(lastTurn.key);
  }
  // 发了新消息(时间线上多了一条用户消息):不管之前翻到哪、展开了什么,都回到底部接着跟随
  const lastUserId = items.findLast((item) => item.type === "user_message")?.id;
  useEffect(() => {
    if (lastUserId !== undefined && !initialKeys.has(lastUserId)) scrollToEnd();
  }, [lastUserId, initialKeys, scrollToEnd]);
  const actions = useMemo<TimelineActions>(
    () => ({
      toggleRun: (runId) => {
        for (const item of items)
          if (item.runId === runId) initialKeys.add(item.id).add(`group:${item.id}`);
        setExpandedRuns((current) => toggled(current, runId));
      },
      toggleGroup: (groupId) => setExpandedGroups((current) => toggled(current, groupId)),
      onExpand: release,
      openDiff: onOpenDiff,
    }),
    [items, initialKeys, release, onOpenDiff],
  );

  return (
    <ActionsContext.Provider value={actions}>
      <ThreadAgentContext.Provider value={agentId}>
        <div className={styles.root}>
          <div className={styles.scroll} ref={scrollRef}>
            <div className={styles.column} data-density="compact" ref={contentRef}>
              {turns.map((turn, turnIndex) => (
                <div
                  key={turn.key}
                  className={styles.turn}
                  data-outline-id={
                    turn.startsWithUser && turn.rows[0]!.kind === "user"
                      ? turn.rows[0]!.item.id
                      : undefined
                  }
                  data-anchored={
                    turnIndex === turns.length - 1 && anchoredTurns.has(turn.key) ? "" : undefined
                  }
                >
                  {turn.rows.map((row, index) => (
                    <FadeIn
                      key={row.key}
                      className={styles.row}
                      animate={!initialKeys.has(row.key)}
                    >
                      <div
                        data-kind={row.kind}
                        data-meta={row.kind === "assistant" && row.meta ? "" : undefined}
                        data-continues={
                          isWorkLog(row) && isWorkLog(turn.rows[index + 1]) ? "" : undefined
                        }
                        className={styles.rowBody}
                      >
                        <RowContent row={row} />
                      </div>
                    </FadeIn>
                  ))}
                </div>
              ))}
            </div>
          </div>
          {outline.length >= OUTLINE_MIN_ENTRIES && (
            <OutlineRail entries={outline} scrollRef={scrollRef} onJump={jump} />
          )}
          {away && (
            <div className={styles.toBottomWrap}>
              <FadeIn from="up">
                <Button
                  icon
                  round
                  className={styles.toBottom}
                  aria-label={t("timeline.scrollToBottom")}
                  title={t("timeline.scrollToBottom")}
                  onClick={scrollToEnd}
                >
                  <ArrowDown size={15} strokeWidth={1.75} aria-hidden />
                </Button>
              </FadeIn>
            </div>
          )}
        </div>
      </ThreadAgentContext.Provider>
    </ActionsContext.Provider>
  );
}
