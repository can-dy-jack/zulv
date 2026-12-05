import type { Checkpoint, Run, TurnItem } from "@zulv/contracts";
import { RichText } from "./RichText.tsx";
import { memo, useCallback, useLayoutEffect, useMemo, useRef } from "react";

const toolStatusLabels = { running: "进行中", completed: "完成", failed: "失败" } as const;

// 每种 type 一个行组件,全部 memo:reducer 只替换变化的那一项,流式输出时只有那一行重渲染。
const ItemRow = memo(function ItemRow({ item }: { readonly item: TurnItem }) {
  switch (item.type) {
    case "user_message":
      return <div className="message user">{item.text}</div>;
    case "assistant_message":
      // 流式中按纯文本渲染(每次更新只重排文本);完成后再走 Markdown。
      return item.status === "completed" ? (
        <div className="message assistant completed">
          <RichText text={item.text} />
        </div>
      ) : (
        <div className={`message assistant ${item.status}`}>{item.text}</div>
      );
    case "reasoning":
      // 与助手消息一致:流式中纯文本,完成后 Markdown。
      return (
        <details className={`message reasoning ${item.status}`} open={item.status === "running"}>
          <summary>思考</summary>
          {item.status === "completed" ? <RichText text={item.text} /> : item.text}
        </details>
      );
    case "tool_call":
      return (
        <div className={`message tool ${item.status}`}>
          <span className="tool-kind">{item.tool?.kind ?? "tool"}</span>
          <span className="tool-title">{item.text}</span>
          <span className="tool-status">{toolStatusLabels[item.status]}</span>
        </div>
      );
    case "error":
      return <div className="message error">{item.text}</div>;
    case "notice":
      return <div className="run-note">{item.text}</div>;
  }
});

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
    <button type="button" className="checkpoint-row" onClick={() => onOpen(checkpoint.runId)}>
      {checkpoint.files.length === 0
        ? "本轮没有文件改动"
        : `${checkpoint.files.length} 个文件 +${additions} −${deletions}`}
    </button>
  );
});

type Row =
  | { readonly kind: "item"; readonly key: string; readonly item: TurnItem }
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
  items.forEach((item, index) => {
    rows.push({ kind: "item", key: item.id, item });
    const next = items[index + 1];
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
  const rows = useMemo(() => buildRows(items, runs, checkpoints), [items, runs, checkpoints]);
  const open = useCallback((runId: string) => onOpenDiff(runId), [onOpenDiff]);

  // 只有用户本来就在底部时才自动滚到底;往上翻了就不动。
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (element !== null && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [rows]);

  return (
    <div
      className="timeline"
      ref={containerRef}
      onScroll={(event) => {
        const el = event.currentTarget;
        stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {rows.map((row) =>
        row.kind === "item" ? (
          <ItemRow key={row.key} item={row.item} />
        ) : row.kind === "checkpoint" ? (
          <CheckpointRow key={row.key} checkpoint={row.checkpoint} onOpen={open} />
        ) : (
          <div key={row.key} className="run-note">
            {row.text}
          </div>
        ),
      )}
    </div>
  );
}
