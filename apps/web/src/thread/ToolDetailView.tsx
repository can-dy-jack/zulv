import type { ToolDetail, ToolDetailBlock, TurnItem } from "@zulv/contracts";
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { parsePatch } from "../panels/diffModel.ts";
import { connection } from "../state/runtime.ts";
import styles from "./ToolDetailView.module.css";
import { useFollowBottom } from "./useFollowBottom.ts";

type State =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly message: string }
  | { readonly kind: "ready"; readonly detail: ToolDetail | null };

/**
 * 工具调用的详情只在展开时取(详情可能很大,不随条目推送)。条目更新了(进行中的
 * 命令又有了新输出,`updatedAt` 会变)就重新取;重新取的时候先留着旧的内容,不闪。
 */
function useToolDetail(item: TurnItem): State {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    let cancelled = false;
    connection.request("getToolDetail", { threadId: item.threadId, itemId: item.id }).then(
      (detail) => !cancelled && setState({ kind: "ready", detail }),
      (error: unknown) => !cancelled && setState({ kind: "error", message: errorText(error) }),
    );
    return () => {
      cancelled = true;
    };
  }, [item.threadId, item.id, item.updatedAt]);
  return state;
}

/** 一段输出:等宽、保留空白,最多这么高、内部滚动;进行中时跟着新输出滚到底。 */
function Output({
  text,
  running,
  className,
}: {
  readonly text: string;
  readonly running: boolean;
  readonly className?: string | undefined;
}) {
  const { ref, onScroll } = useFollowBottom<HTMLPreElement>(running, text);
  return (
    <pre ref={ref} onScroll={onScroll} className={`${styles.output} ${className ?? ""} selectable`}>
      {text}
    </pre>
  );
}

const DiffBlock = memo(function DiffBlock({
  block,
}: {
  readonly block: Extract<ToolDetailBlock, { type: "diff" }>;
}) {
  const { t } = useTranslation();
  const lines = useMemo(() => parsePatch(block.patch)[0]?.lines ?? [], [block.patch]);
  const slash = block.path.lastIndexOf("/");
  return (
    <div className={styles.diff}>
      <div className={styles.diffHead}>
        <span className={styles.path} title={block.path}>
          <span className={styles.dir}>{block.path.slice(0, slash + 1)}</span>
          {block.path.slice(slash + 1)}
        </span>
        <span className={styles.add}>+{block.additions}</span>
        <span className={styles.del}>−{block.deletions}</span>
      </div>
      {lines.length > 0 && (
        <div className={`${styles.diffLines} selectable`}>
          {lines.map((line, index) =>
            line.kind === "hunk" ? (
              // eslint-disable-next-line react/no-array-index-key
              <div key={index} className={styles.hunk} aria-hidden>
                ⋯
              </div>
            ) : (
              // eslint-disable-next-line react/no-array-index-key
              <div key={index} className={styles.line} data-kind={line.kind}>
                <span className={styles.sign} aria-hidden>
                  {line.kind === "add" ? "+" : line.kind === "del" ? "−" : " "}
                </span>
                <span className={styles.lineText}>{line.text || " "}</span>
              </div>
            ),
          )}
        </div>
      )}
      {block.truncated === true && (
        <div className={styles.note}>
          {block.patch === ""
            ? t("timeline.toolDetail.diffSkipped")
            : t("timeline.toolDetail.truncated")}
        </div>
      )}
    </div>
  );
});

/** 展开的工具调用:输入(命令行或参数)、输出、diff。 */
export function ToolDetailView({ item }: { readonly item: TurnItem }) {
  const { t } = useTranslation();
  const state = useToolDetail(item);
  const running = item.status === "running";
  if (state.kind === "loading") return <div className={styles.status}>{t("common.loading")}</div>;
  if (state.kind === "error") return <div className={styles.error}>{state.message}</div>;
  const detail = state.detail;
  if (detail?.cleared === true)
    return <div className={styles.status}>{t("timeline.toolDetail.cleared")}</div>;
  if (detail === null || (detail.input === undefined && detail.blocks.length === 0))
    return <div className={styles.status}>{t("timeline.toolDetail.empty")}</div>;
  const command = item.tool?.kind === "execute";
  return (
    <div className={styles.root}>
      {detail.input !== undefined && (
        <Output
          text={command ? `$ ${detail.input}` : detail.input}
          running={false}
          className={styles.input}
        />
      )}
      {detail.blocks.map((block, index) =>
        block.type === "text" ? (
          // eslint-disable-next-line react/no-array-index-key
          <div key={index}>
            <Output text={block.text} running={running} />
            {block.truncated === true && (
              <div className={styles.note}>{t("timeline.toolDetail.truncated")}</div>
            )}
          </div>
        ) : (
          // eslint-disable-next-line react/no-array-index-key
          <DiffBlock key={index} block={block} />
        ),
      )}
    </div>
  );
}
