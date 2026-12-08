import type { TurnItem } from "@zulv/contracts";
import { ChevronRight, CircleAlert, FoldVertical } from "lucide-react";
import { formatTokens } from "../agents/modelInfo.ts";
import { useTranslation } from "../i18n/index.ts";
import { RichText } from "../markdown/RichText.tsx";
import styles from "./CompactionRow.module.css";

/**
 * 时间线里的一次上下文压缩:一条分隔线,写明状态、谁发起的、压缩前后的 token 数;
 * 有摘要时可以展开看(兜底压缩的摘要就是新会话拿到的全部上下文)。
 */
export function CompactionRow({ item }: { readonly item: TurnItem }) {
  const { t } = useTranslation();
  const info = item.compaction;
  const summary = item.text.trim();
  const running = item.status === "running";
  const failed = item.status === "failed";
  const tokens =
    info?.tokensBefore !== undefined && info.tokensAfter !== undefined
      ? `${formatTokens(info.tokensBefore)} → ${formatTokens(info.tokensAfter)}`
      : null;
  const label = running
    ? t("compaction.running")
    : failed
      ? t("compaction.failed")
      : t("compaction.done");
  const details = [
    info?.trigger === "auto" ? t("compaction.auto") : null,
    info?.mode === "fallback" && !running && !failed ? t("compaction.newSession") : null,
    tokens,
  ].filter((part): part is string => part !== null);
  const line = (
    <>
      {failed ? (
        <CircleAlert size={13} strokeWidth={1.75} aria-hidden />
      ) : (
        <FoldVertical size={13} strokeWidth={1.75} aria-hidden />
      )}
      <span className={running ? styles.shine : undefined}>{label}</span>
      {details.length > 0 && <span className={styles.details}>· {details.join(" · ")}</span>}
    </>
  );
  if (summary === "" || running)
    return (
      <div className={styles.root} data-status={item.status} data-compaction>
        <span className={styles.line}>{line}</span>
      </div>
    );
  return (
    <details className={styles.root} data-status={item.status} data-compaction>
      <summary className={styles.line}>
        {line}
        <ChevronRight size={13} strokeWidth={1.75} className={styles.chevron} aria-hidden />
      </summary>
      <div className={`${styles.summary} selectable`}>
        <div className={styles.summaryTitle}>{t("compaction.summary")}</div>
        <RichText text={summary} />
      </div>
    </details>
  );
}
