import type { RuntimeRequest } from "@zulv/contracts";
import { memo, useState } from "react";

interface ApprovalCardProps {
  readonly request: RuntimeRequest;
  readonly onRespond: (request: RuntimeRequest, optionId: string) => Promise<void>;
}

// 每个请求都必须能被拒绝;不做"自动批准"。
export const ApprovalCard = memo(function ApprovalCard({ request, onRespond }: ApprovalCardProps) {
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
    <div className="approval-card">
      <div className="approval-title">{request.title}</div>
      <div className="approval-options">
        {request.options.map((option) => (
          <button
            key={option.optionId}
            type="button"
            disabled={busy}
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
