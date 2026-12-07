import type { RuntimeRequest } from "@zulv/contracts";
import { ShieldQuestion } from "lucide-react";
import { memo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import styles from "./ApprovalCard.module.css";
import { Button } from "../ui/Button.tsx";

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
  const { t } = useTranslation();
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
    <div className={styles.root} role="group" aria-label={t("approval.title")}>
      <div className={styles.head}>
        <ShieldQuestion size={16} strokeWidth={1.75} aria-hidden />
        <span className={styles.label}>{t("approval.title")}</span>
      </div>
      <div className={`${styles.title} selectable`}>{request.title}</div>
      <div className={styles.options}>
        {request.options.map((option) => (
          <Button
            key={option.optionId}
            variant={option.kind.startsWith("allow") ? "primary" : "outline"}
            disabled={busy || disabled}
            onClick={() => void respond(option.optionId)}
          >
            {option.name}
          </Button>
        ))}
      </div>
    </div>
  );
});
