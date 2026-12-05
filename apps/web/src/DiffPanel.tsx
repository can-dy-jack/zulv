import type { TurnDiff } from "@zulv/contracts";
import { memo, useEffect, useState } from "react";

interface DiffPanelProps {
  readonly runId: string;
  readonly load: (runId: string) => Promise<TurnDiff>;
  readonly onClose: () => void;
}

const lineClass = (line: string) =>
  line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ")
    ? "meta"
    : line.startsWith("+")
      ? "add"
      : line.startsWith("-")
        ? "del"
        : line.startsWith("@@")
          ? "hunk"
          : "";

const PatchView = memo(function PatchView({ patch }: { readonly patch: string }) {
  return (
    <pre className="patch">
      {patch.split("\n").map((line, index) => (
        <div key={index} className={`diff-line ${lineClass(line)}`}>
          {line === "" ? " " : line}
        </div>
      ))}
    </pre>
  );
});

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly diff: TurnDiff };

export function DiffPanel({ runId, load, onClose }: DiffPanelProps) {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    setState({ kind: "loading" });
    load(runId).then(
      (diff) => !cancelled && setState({ kind: "ready", diff }),
      (error: unknown) =>
        !cancelled &&
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : String(error),
        }),
    );
    return () => {
      cancelled = true;
    };
  }, [runId, load]);

  return (
    <aside className="diff-panel">
      <header>
        <span>本轮改动</span>
        <button type="button" onClick={onClose}>
          关闭
        </button>
      </header>
      {state.kind === "loading" && <div className="empty">加载中…</div>}
      {state.kind === "error" && <div className="form-error">{state.message}</div>}
      {state.kind === "ready" && (
        <>
          {state.diff.truncated && <div className="form-error">补丁过大,已截断显示</div>}
          <PatchView patch={state.diff.patch} />
        </>
      )}
    </aside>
  );
}
