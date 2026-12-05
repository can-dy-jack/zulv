import type { Checkpoint, Run, TurnItem } from "@zulv/contracts";
import {
  ArrowDown,
  ArrowRightLeft,
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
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
import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RichText } from "./RichText.tsx";
import styles from "./Timeline.module.css";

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

const toolStatusLabels = { running: "进行中", completed: "完成", failed: "失败" } as const;

function CopyButton({ text }: { readonly text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={styles.copy}
      aria-label="复制"
      title={copied ? "已复制" : "复制"}
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? (
        <Check size={14} strokeWidth={1.75} aria-hidden />
      ) : (
        <Copy size={14} strokeWidth={1.75} aria-hidden />
      )}
    </button>
  );
}

const ToolRow = memo(function ToolRow({ item }: { readonly item: TurnItem }) {
  const Icon = toolIcons[item.tool?.kind ?? ""] ?? Wrench;
  return (
    <div className={styles.tool} data-status={item.status}>
      <Icon size={14} strokeWidth={1.75} className={styles.toolIcon} aria-hidden />
      <span className={styles.toolTitle} title={item.text}>
        {item.text}
      </span>
      <span className={styles.toolStatus} title={toolStatusLabels[item.status]}>
        {item.status === "running" ? (
          <LoaderCircle size={14} strokeWidth={1.75} className={styles.spin} aria-hidden />
        ) : item.status === "failed" ? (
          <X size={14} strokeWidth={2} aria-hidden />
        ) : (
          <Check size={14} strokeWidth={2} aria-hidden />
        )}
        <span className={styles.srOnly}>{toolStatusLabels[item.status]}</span>
      </span>
    </div>
  );
});

function ToolGroup({ items }: { readonly items: ReadonlyArray<TurnItem> }) {
  return (
    <div className={styles.tools}>
      {items.map((item) => (
        <ToolRow key={item.id} item={item} />
      ))}
    </div>
  );
}

// 每种 type 一个行组件,全部 memo:reducer 只替换变化的那一项,流式输出时只有那一行重渲染。
const ItemRow = memo(function ItemRow({ item }: { readonly item: TurnItem }) {
  switch (item.type) {
    case "user_message":
      return (
        <div className={`${styles.user} selectable`}>
          <div className={styles.userBubble}>{item.text}</div>
        </div>
      );
    case "assistant_message":
      // 流式中按纯文本渲染(每次更新只重排文本);完成后再走 Markdown。
      return item.status === "completed" ? (
        <div className={`${styles.assistant} selectable`}>
          <RichText text={item.text} />
          <CopyButton text={item.text} />
        </div>
      ) : (
        <div
          className={`${styles.assistant} ${styles.streaming} selectable`}
          data-status={item.status}
        >
          {item.text === "" ? (
            <span className={styles.dots} aria-label="正在输入">
              <i />
              <i />
              <i />
            </span>
          ) : (
            <span className={styles.plain}>{item.text}</span>
          )}
        </div>
      );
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
            {item.status === "running" ? "思考中…" : "思考"}
          </summary>
          <div className={`${styles.reasoningBody} selectable`}>
            {item.status === "completed" ? (
              <RichText text={item.text} />
            ) : (
              <span className={styles.plain}>{item.text}</span>
            )}
          </div>
        </details>
      );
    case "tool_call":
      return <ToolGroup items={[item]} />;
    case "error":
      return (
        <div className={`${styles.error} selectable`}>
          <CircleAlert size={15} strokeWidth={1.75} aria-hidden />
          <span>{item.text}</span>
        </div>
      );
    case "notice":
      return <Notice text={item.text} />;
  }
});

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
  const additions = checkpoint.files.reduce((sum, file) => sum + file.additions, 0);
  const deletions = checkpoint.files.reduce((sum, file) => sum + file.deletions, 0);
  return (
    <button type="button" className={styles.checkpoint} onClick={() => onOpen(checkpoint.runId)}>
      <FileDiff size={14} strokeWidth={1.75} aria-hidden />
      {checkpoint.files.length === 0 ? (
        "本轮没有文件改动"
      ) : (
        <>
          {checkpoint.files.length} 个文件
          <span className={styles.add}>+{additions}</span>
          <span className={styles.del}>−{deletions}</span>
        </>
      )}
      <ChevronRight size={14} strokeWidth={1.75} aria-hidden />
    </button>
  );
});

type Row =
  | { readonly kind: "item"; readonly key: string; readonly item: TurnItem }
  | { readonly kind: "tools"; readonly key: string; readonly items: ReadonlyArray<TurnItem> }
  | { readonly kind: "checkpoint"; readonly key: string; readonly checkpoint: Checkpoint }
  | { readonly kind: "run-note"; readonly key: string; readonly text: string };

function buildRows(
  items: ReadonlyArray<TurnItem>,
  runs: ReadonlyArray<Run>,
  checkpoints: ReadonlyArray<Checkpoint>,
): Row[] {
  const rows: Row[] = [];
  const closeRun = (runId: string) => {
    const run = runs.find((candidate) => candidate.id === runId);
    if (run?.status === "interrupted")
      rows.push({ kind: "run-note", key: `note:${runId}`, text: "已停止" });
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

interface TimelineProps {
  readonly items: ReadonlyArray<TurnItem>;
  readonly runs: ReadonlyArray<Run>;
  readonly checkpoints: ReadonlyArray<Checkpoint>;
  readonly onOpenDiff: (runId: string) => void;
}

export function Timeline({ items, runs, checkpoints, onOpenDiff }: TimelineProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const rows = useMemo(() => buildRows(items, runs, checkpoints), [items, runs, checkpoints]);
  const open = useCallback((runId: string) => onOpenDiff(runId), [onOpenDiff]);

  // 只有用户本来就在底部时才自动滚到底;往上翻了就不动。
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (element !== null && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [rows]);

  return (
    <div className={styles.root}>
      <div
        className={styles.scroll}
        ref={containerRef}
        onScroll={(event) => {
          const el = event.currentTarget;
          const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
          stickToBottom.current = bottom;
          setAtBottom(bottom);
        }}
      >
        <div className={styles.column}>
          {rows.length === 0 && <div className={styles.empty}>发送一条消息,开始这个线程。</div>}
          {rows.map((row) =>
            row.kind === "item" ? (
              <ItemRow key={row.key} item={row.item} />
            ) : row.kind === "tools" ? (
              <ToolGroup key={row.key} items={row.items} />
            ) : row.kind === "checkpoint" ? (
              <CheckpointRow key={row.key} checkpoint={row.checkpoint} onOpen={open} />
            ) : (
              <Notice key={row.key} text={row.text} />
            ),
          )}
        </div>
      </div>
      {!atBottom && (
        <button
          type="button"
          className={styles.toBottom}
          aria-label="滚动到底部"
          title="滚动到底部"
          onClick={() => {
            const element = containerRef.current;
            if (element !== null)
              element.scrollTo({ top: element.scrollHeight, behavior: "smooth" });
          }}
        >
          <ArrowDown size={16} strokeWidth={1.75} aria-hidden />
        </button>
      )}
    </div>
  );
}
