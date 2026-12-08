import type { Checkpoint, Run, TurnItem } from "@zulv/contracts";
import { AttachmentThumbs } from "../composer/AttachmentThumbs.tsx";
import {
  ArrowDown,
  ArrowRightLeft,
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  FileDiff,
  FilePen,
  FileText,
  Globe,
  LoaderCircle,
  Search,
  Terminal,
  Trash2,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";
import { useTranslation } from "../i18n/index.ts";
import { itemText } from "../i18n/messages.ts";
import { RichText } from "../markdown/RichText.tsx";
import styles from "./Timeline.module.css";
import { CompactionRow } from "./CompactionRow.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { FadeIn } from "../ui/Motion.tsx";
import { useCopied } from "../ui/useCopied.ts";
import { useFollowEnd } from "./useFollowEnd.ts";
import { useThrottledValue } from "./useThrottledValue.ts";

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

function CopyButton({
  text,
  className,
}: {
  readonly text: string;
  readonly className?: string | undefined;
}) {
  const { t } = useTranslation();
  const [copied, copy] = useCopied();
  return (
    <Button
      variant="ghost"
      size="sm"
      icon
      className={className}
      aria-label={t("common.copy")}
      title={copied ? t("common.copied") : t("common.copy")}
      onClick={() => copy(text)}
    >
      <CopyIcon copied={copied} size={14} />
    </Button>
  );
}

const ToolRow = memo(function ToolRow({ item }: { readonly item: TurnItem }) {
  const { t } = useTranslation();
  const statusLabel = t(`status.tool.${item.status}`);
  const Icon = toolIcons[item.tool?.kind ?? ""] ?? Wrench;
  return (
    <div className={styles.tool} data-status={item.status}>
      <Icon size={14} strokeWidth={1.75} className={styles.toolIcon} aria-hidden />
      <span className={styles.toolTitle} title={item.text}>
        {item.text}
      </span>
      <span className={styles.toolStatus} title={statusLabel}>
        {item.status === "running" ? (
          <LoaderCircle size={14} strokeWidth={1.75} className={styles.spin} aria-hidden />
        ) : item.status === "failed" ? (
          <X size={14} strokeWidth={2} aria-hidden />
        ) : (
          <Check size={14} strokeWidth={2} aria-hidden />
        )}
        <span className={styles.srOnly}>{statusLabel}</span>
      </span>
    </div>
  );
});

// 内容变多时跟着滚到底(进行中的思考、新增的工具调用);用户往上翻了就不动。
function useFollowBottom<T extends HTMLElement>(active: boolean, dependency: unknown) {
  const ref = useRef<T>(null);
  const following = useRef(true);
  useLayoutEffect(() => {
    const element = ref.current;
    if (active && element !== null && following.current) element.scrollTop = element.scrollHeight;
  }, [active, dependency]);
  const onScroll = useCallback((event: UIEvent<T>) => {
    const el = event.currentTarget;
    following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  }, []);
  return { ref, onScroll };
}

// 流式文本最多每 STREAM_THROTTLE_MS 渲染一次 Markdown;结束时立刻补齐
const STREAM_THROTTLE_MS = 120;

function AssistantMessage({ item }: { readonly item: TurnItem }) {
  const { t } = useTranslation();
  const streaming = item.status === "running";
  const text = useThrottledValue(item.text, STREAM_THROTTLE_MS, streaming);
  const images = item.attachments ?? [];
  return (
    <div
      className={`${styles.assistant} ${streaming ? styles.streaming : ""} selectable`}
      data-status={item.status}
    >
      {images.length > 0 && <AttachmentThumbs attachments={images} size="large" />}
      {text === "" ? (
        images.length > 0 ? null : (
          <span className={styles.dots} aria-label={t("timeline.typing")}>
            <i />
            <i />
            <i />
          </span>
        )
      ) : (
        <RichText text={text} streaming={streaming} streamingId={item.id} />
      )}
      {!streaming && item.text !== "" && (
        <div className={styles.actions}>
          <CopyButton text={item.text} className={styles.copy} />
        </div>
      )}
    </div>
  );
}

function ReasoningBody({ item }: { readonly item: TurnItem }) {
  const running = item.status === "running";
  const text = useThrottledValue(item.text, STREAM_THROTTLE_MS, running);
  const { ref, onScroll } = useFollowBottom<HTMLDivElement>(running, text);
  return (
    <div ref={ref} onScroll={onScroll} className={`${styles.reasoningBody} selectable`}>
      <RichText text={text} streaming={running} streamingId={item.id} />
    </div>
  );
}

function ToolGroup({ items }: { readonly items: ReadonlyArray<TurnItem> }) {
  const { ref, onScroll } = useFollowBottom<HTMLDivElement>(true, items.length);
  return (
    <div ref={ref} onScroll={onScroll} className={styles.tools}>
      {items.map((item) => (
        <ToolRow key={item.id} item={item} />
      ))}
    </div>
  );
}

// 每种 type 一个行组件,全部 memo:reducer 只替换变化的那一项,流式输出时只有那一行重渲染。
const ItemRow = memo(function ItemRow({ item }: { readonly item: TurnItem }) {
  const { t } = useTranslation();
  switch (item.type) {
    case "user_message":
      return (
        <div className={styles.user}>
          <CopyButton text={item.text} className={styles.userCopy} />
          <div className={`${styles.userBubble} selectable`}>
            {item.attachments !== undefined && item.attachments.length > 0 && (
              <AttachmentThumbs attachments={item.attachments} />
            )}
            {item.text}
          </div>
        </div>
      );
    case "assistant_message":
      return <AssistantMessage item={item} />;
    case "reasoning":
      // 与助手消息一致:流式中纯文本,完成后 Markdown。
      return (
        <details
          className={styles.reasoning}
          data-status={item.status}
          open={item.status === "running"}
        >
          <summary className={styles.reasoningSummary}>
            <ChevronRight size={14} strokeWidth={1.75} className={styles.chevron} aria-hidden />
            {item.status === "running" ? (
              <span className={styles.shine}>{t("timeline.thinking")}</span>
            ) : (
              t("timeline.thought")
            )}
          </summary>
          <ReasoningBody item={item} />
        </details>
      );
    case "tool_call":
      return <ToolGroup items={[item]} />;
    case "error":
      return (
        <div className={`${styles.error} selectable`}>
          <CircleAlert size={15} strokeWidth={1.75} aria-hidden />
          <span>{itemText(item)}</span>
        </div>
      );
    case "notice":
      return <Notice text={itemText(item)} />;
    case "compaction":
      return <CompactionRow item={item} />;
  }
});

function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(total / 60);
  return minutes === 0 ? `${total}s` : `${minutes}m ${String(total % 60).padStart(2, "0")}s`;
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
  return <>{t("timeline.workingFor", { time: formatElapsed(now - start) })}</>;
}

// 照 Dispatch:回合进行中,时间线末尾一直有"Working for 12s";还没有任何实时内容(思考、回复、工具)时,上面再加一行带扫光的"Thinking"。
function WorkingRows({ working }: { readonly working: WorkingState }) {
  const { t } = useTranslation();
  return (
    <div className={styles.workingRows} role="status">
      {working.idle && (
        <div className={styles.thinkingRow}>
          <Brain size={14} strokeWidth={1.75} className={styles.thinkingIcon} aria-hidden />
          <span className={styles.shine}>{t("timeline.thinking")}</span>
        </div>
      )}
      <div className={styles.workingFor}>
        <span className={styles.workingDot} aria-hidden />
        <WorkingTimer since={working.startedAt} />
      </div>
    </div>
  );
}

function Notice({ text }: { readonly text: string }) {
  return <div className={styles.notice}>{text}</div>;
}

const CheckpointRow = memo(function CheckpointRow({
  checkpoint,
  onOpen,
}: {
  readonly checkpoint: Checkpoint;
  readonly onOpen: (runId: string) => void;
}) {
  const { t } = useTranslation();
  const additions = checkpoint.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = checkpoint.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <Button size="sm" className={styles.checkpoint} onClick={() => onOpen(checkpoint.runId)}>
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

type Row =
  | { readonly kind: "item"; readonly key: string; readonly item: TurnItem }
  | { readonly kind: "tools"; readonly key: string; readonly items: ReadonlyArray<TurnItem> }
  | { readonly kind: "checkpoint"; readonly key: string; readonly checkpoint: Checkpoint }
  | { readonly kind: "run-note"; readonly key: string };

function buildRows(
  items: ReadonlyArray<TurnItem>,
  runs: ReadonlyArray<Run>,
  checkpoints: ReadonlyArray<Checkpoint>,
): Row[] {
  const rows: Row[] = [];
  const closeRun = (runId: string) => {
    const run = runs.find((candidate) => candidate.id === runId);
    if (run?.status === "interrupted") rows.push({ kind: "run-note", key: `note:${runId}` });
    const checkpoint = checkpoints.find((candidate) => candidate.runId === runId);
    if (checkpoint !== undefined)
      rows.push({ kind: "checkpoint", key: `checkpoint:${runId}`, checkpoint });
  };
  let tools: TurnItem[] = [];
  const flushTools = () => {
    if (tools.length > 0) rows.push({ kind: "tools", key: `tools:${tools[0]!.id}`, items: tools });
    tools = [];
  };
  items.forEach((item, index) => {
    // 连续的工具调用合成一张卡片
    if (item.type === "tool_call") tools.push(item);
    else {
      flushTools();
      rows.push({ kind: "item", key: item.id, item });
    }
    const next = items[index + 1];
    if (next === undefined || next.runId !== item.runId || next.type !== "tool_call") flushTools();
    if (next === undefined || next.runId !== item.runId) closeRun(item.runId);
  });
  return rows;
}

export interface WorkingState {
  readonly startedAt: string | null;
  /** 末尾没有任何正在进行的条目:agent 还在想,界面上没有别的动静。 */
  readonly idle: boolean;
}

interface TimelineProps {
  readonly items: ReadonlyArray<TurnItem>;
  readonly runs: ReadonlyArray<Run>;
  readonly checkpoints: ReadonlyArray<Checkpoint>;
  /** 有回合在跑(不含等审批)时给出开始时间和是否空闲;否则 null。 */
  readonly working: WorkingState | null;
  readonly onOpenDiff: (runId: string) => void;
}

export function Timeline({ items, runs, checkpoints, working, onOpenDiff }: TimelineProps) {
  const { t } = useTranslation();
  const { scrollRef, contentRef, away, scrollToEnd } = useFollowEnd<
    HTMLDivElement,
    HTMLDivElement
  >();
  const rows = useMemo(() => buildRows(items, runs, checkpoints), [items, runs, checkpoints]);
  // 首次渲染时已有的行(打开线程时的历史)不播进场动画,之后新增的才播
  const [initialKeys] = useState(() => new Set(rows.map((row) => row.key)));
  const open = useCallback((runId: string) => onOpenDiff(runId), [onOpenDiff]);

  return (
    <div className={styles.root}>
      <div className={styles.scroll} ref={scrollRef}>
        <div className={styles.column} ref={contentRef}>
          {rows.map((row) => (
            <FadeIn key={row.key} className={styles.row} animate={!initialKeys.has(row.key)}>
              {row.kind === "item" ? (
                <ItemRow item={row.item} />
              ) : row.kind === "tools" ? (
                <ToolGroup items={row.items} />
              ) : row.kind === "checkpoint" ? (
                <CheckpointRow checkpoint={row.checkpoint} onOpen={open} />
              ) : (
                <Notice text={t("timeline.stopped")} />
              )}
            </FadeIn>
          ))}
          {working !== null && <WorkingRows working={working} />}
        </div>
      </div>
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
  );
}
