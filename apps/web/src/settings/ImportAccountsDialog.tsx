import type { AgentAccountImport } from "@zulv/contracts";
import { FileUp } from "lucide-react";
import { useRef, useState } from "react";
import { importAgentAccounts } from "../agents/agents.ts";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { useTranslation } from "../i18n/index.ts";
import { errorText } from "../i18n/messages.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { Switch } from "../ui/Switch.tsx";
import styles from "./ImportAccountsDialog.module.css";

const PLACEHOLDER = `[{ "refreshToken": "…", "provider": "Google" }]`;

interface ImportAccountsDialogProps {
  /** 建在哪个预设下。 */
  readonly base: string;
  readonly onClose: () => void;
}

/** 从账号 JSON 建实例:粘贴或选文件,一个账号一个独立实例,结果逐条列出。 */
export function ImportAccountsDialog({ base, onClose }: ImportAccountsDialogProps) {
  const { t } = useTranslation();
  const [json, setJson] = useState("");
  const [share, setShare] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<AgentAccountImport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const readFiles = async (files: ReadonlyArray<File>) => {
    const file = files[0];
    if (file === undefined) return;
    setError(null);
    setResult(null);
    try {
      setJson(await file.text());
    } catch (reason) {
      setError(errorText(reason));
    }
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const next = await importAgentAccounts({ base, json, shareConfig: share });
      setResult(next);
      // 全部进了账号目录才清掉输入框里的凭据;没导进去的留着改了重试
      const done = (status: string) => status === "imported" || status === "duplicate";
      if (next.problem === undefined && next.accounts.every((item) => done(item.status)))
        setJson("");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      nested
      variant="wide"
      title={t("agents.import.title")}
      description={t("agents.import.description")}
      onOpenChange={(next) => {
        // 导入中关掉看不到结果
        if (!next && !busy) onClose();
      }}
    >
      <ErrorBoundary
        fallback={({ error: crash, componentStack, reset }) => (
          <PanelCrash error={crash} componentStack={componentStack} onRetry={reset} />
        )}
      >
        <div className={styles.root}>
          <textarea
            className={styles.input}
            value={json}
            placeholder={PLACEHOLDER}
            aria-label={t("agents.import.title")}
            spellCheck={false}
            autoComplete="off"
            disabled={busy}
            onChange={(event) => {
              setJson(event.target.value);
              setResult(null);
            }}
          />
          <div className={styles.share}>
            <span>{t("agents.import.shareConfig")}</span>
            <Switch
              size="sm"
              checked={share}
              disabled={busy}
              aria-label={t("agents.import.shareConfig")}
              onCheckedChange={setShare}
            />
          </div>
          <div className={styles.warning}>{t("agents.import.warning")}</div>

          {result?.problem !== undefined && (
            <div className="form-error" role="alert">
              {t(`agents.import.problem.${result.problem}`)}
            </div>
          )}
          {error !== null && <div className="form-error">{error}</div>}
          {result !== null && result.accounts.length > 0 && (
            <ol className={styles.results}>
              {result.accounts.map((item, index) => (
                <li key={item.agentId ?? index} data-status={item.status}>
                  <span className={styles.account}>
                    {item.email ?? t("agents.import.account", { index: index + 1 })}
                  </span>
                  <span className={styles.status}>{t(`agents.import.status.${item.status}`)}</span>
                  {item.detail !== undefined && (
                    <span className={styles.detail}>{item.detail}</span>
                  )}
                </li>
              ))}
            </ol>
          )}

          <div className={styles.actions}>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json,text/plain"
              hidden
              onChange={(event) => {
                void readFiles([...(event.target.files ?? [])]);
                event.target.value = "";
              }}
            />
            <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
              <FileUp size={14} strokeWidth={1.75} aria-hidden />
              {t("agents.import.chooseFile")}
            </Button>
            <Button
              size="sm"
              variant="primary"
              disabled={busy || json.trim() === ""}
              onClick={() => void submit()}
            >
              {busy ? t("agents.import.importing") : t("agents.import.submit")}
            </Button>
          </div>
        </div>
      </ErrorBoundary>
    </Dialog>
  );
}
