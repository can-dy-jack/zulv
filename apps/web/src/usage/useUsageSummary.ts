import type { UsageSummaryParams, UsageSummaryResult, UsagePatternsResult } from "@zulv/contracts";
import { useEffect, useState } from "react";
import { errorText } from "../i18n/messages.ts";
import { useConnectionStatus } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";

export interface UsageSummaryState {
  /** 上一次成功的结果:换筛选重新加载期间继续显示它,界面不闪。 */
  readonly data: UsageSummaryResult | UsagePatternsResult | null;
  readonly loading: boolean;
  readonly error: string | null;
}

/** 参数由页面 memoize；切换筛选只认最后一次请求的结果。 */
export function useUsageSummary(params: UsageSummaryParams, patterns = false): UsageSummaryState {
  const connected = useConnectionStatus() === "open";
  const [data, setData] = useState<UsageSummaryState["data"]>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!connected) return;
    let current = true;
    setLoading(true);
    const request = patterns
      ? connection.request("getUsagePatterns", params)
      : connection.request("getUsageSummary", params);
    request.then(
      (result) => {
        if (!current) return;
        setData(result);
        setError(null);
        setLoading(false);
      },
      (reason: unknown) => {
        if (!current) return;
        setError(errorText(reason));
        setLoading(false);
      },
    );
    return () => {
      current = false;
    };
  }, [params, connected, patterns]);
  return { data, loading, error };
}
