import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { parsePatch } from "../panels/diffModel.ts";
import { connection } from "../state/runtime.ts";
import { Select } from "../ui/Select.tsx";
import { AttemptDiffFile } from "./AttemptDiffFile.tsx";
import type { Attempt } from "./attempts.ts";
import styles from "./AttemptsDialog.module.css";

/**
 * 两个方案之间的 diff:选一个当基准(从)、一个当对象(到),看对象比基准多改了什么
 * (两边的工作区,含未提交的改动,直接互相比;不是各自相对起点)。
 */
export function AttemptPair({ attempts }: { readonly attempts: ReadonlyArray<Attempt> }) {
  const { t } = useTranslation();
  const [from, setFrom] = useState(attempts[0]!.entry.thread.id);
  const [to, setTo] = useState(attempts[1]!.entry.thread.id);
  const [state, setState] = useState<
    | { readonly kind: "loading" }
    | { readonly kind: "error"; readonly message: string }
    | { readonly kind: "ready"; readonly patch: string; readonly truncated: boolean }
  >({ kind: "loading" });
  useEffect(() => {
    if (from === to) return;
    let live = true;
    setState({ kind: "loading" });
    connection.request("getAttemptsDiff", { threadId: from, otherThreadId: to }).then(
      (diff) => live && setState({ kind: "ready", ...diff }),
      (reason: unknown) => live && setState({ kind: "error", message: errorText(reason) }),
    );
    return () => {
      live = false;
    };
  }, [from, to]);
  const files = useMemo(() => (state.kind === "ready" ? parsePatch(state.patch) : []), [state]);
  const options = attempts.map((attempt) => ({
    value: attempt.entry.thread.id,
    label: t("attempts.attempt", { index: attempt.index, count: attempts.length }),
  }));
  return (
    <div className={styles.pair} data-attempt-pair>
      <div className={styles.pairBar}>
        <span>{t("attempts.pairFrom")}</span>
        <Select label={t("attempts.pairFrom")} value={from} options={options} onChange={setFrom} />
        <span>{t("attempts.pairTo")}</span>
        <Select label={t("attempts.pairTo")} value={to} options={options} onChange={setTo} />
      </div>
      {from === to ? (
        <div className={styles.note}>{t("attempts.pairSame")}</div>
      ) : state.kind === "loading" ? (
        <div className={styles.note}>{t("common.loading")}</div>
      ) : state.kind === "error" ? (
        <div className="form-error">{state.message}</div>
      ) : (
        <div className={styles.diff}>
          {files.length === 0 && <div className={styles.note}>{t("attempts.pairIdentical")}</div>}
          {files.map((file, index) => (
            <AttemptDiffFile key={`${index}:${file.path}`} file={file} />
          ))}
          {state.truncated && <div className="form-error">{t("diff.truncated")}</div>}
        </div>
      )}
    </div>
  );
}
