import type { RuntimeRequest } from "@zulv/contracts";
import { ShieldQuestion } from "lucide-react";
import { memo, useState } from "react";
import styles from "./ApprovalCard.module.css";

interface ApprovalCardProps {
  readonly request: RuntimeRequest;
  readonly onRespond: (request: RuntimeRequest, optionId: string) => Promise<void>;
  /** 没有写权限的(只读)连接只能看,不能批准或拒绝。 */
  readonly disabled?: boolean;
}

// 每个请求都必须能被拒绝;不做"自动批准"。
export const ApprovalCard = memo(function ApprovalCard({
  request,
  onRespond,
  disabled = false,
}: ApprovalCardProps) {
  const [busy, setBusy] = useState(false);

  async function respond(optionId: string) {
    setBusy(true);
    try {
      await onRespond(request, optionId);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={styles.root} role="group" aria-label="需要你确认">
      <div className={styles.head}>
        <ShieldQuestion size={16} strokeWidth={1.75} aria-hidden />
        <span className={styles.label}>需要你确认</span>
      </div>
      <div className={`${styles.title} selectable`}>{request.title}</div>
      <div className={styles.options}>
        {request.options.map((option) => (
          <button
            key={option.optionId}
            type="button"
            disabled={busy || disabled}
            className={option.kind.startsWith("allow") ? "primary" : undefined}
            onClick={() => void respond(option.optionId)}
          >
            {option.name}
          </button>
        ))}
      </div>
    </div>
  );
});
