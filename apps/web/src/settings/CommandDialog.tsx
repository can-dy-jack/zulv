import type { AgentKind } from "@zulv/contracts";
import { Info } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import styles from "./AddProviderDialog.module.css";

interface CommandDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly kind: AgentKind;
  readonly onKindChange: (kind: AgentKind) => void;
  readonly command: string;
  readonly onCommandChange: (command: string) => void;
  /** 命令不为空时点"下一步"。 */
  readonly onConfirm: () => void;
}

/** 本地命令:开在"添加提供商"向导之上的独立对话框,填协议和启动命令。 */
export function CommandDialog({
  open,
  onOpenChange,
  kind,
  onKindChange,
  command,
  onCommandChange,
  onConfirm,
}: CommandDialogProps) {
  const { t } = useTranslation();
  const missing = command.trim() === "";
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agents.wizard.localCommand")}
      nested
      above
      opaque
    >
      <form
        className={styles.commandForm}
        onSubmit={(event) => {
          event.preventDefault();
          if (!missing) onConfirm();
        }}
      >
        <div className={styles.field}>
          <span className={styles.fieldLabel}>{t("agents.kind")}</span>
          <SegmentedControl
            label={t("agents.kind")}
            value={kind}
            options={[
              { value: "acp", label: t("agents.kindAcp") },
              { value: "pi", label: t("agents.kindPi") },
            ]}
            onChange={onKindChange}
          />
        </div>
        <label className={styles.field}>
          <span className={styles.fieldLabelRow}>
            <span className={styles.fieldLabel}>{t("agents.command")}</span>
            <Tooltip
              side="top"
              align="start"
              trigger={
                <button
                  type="button"
                  className={`${styles.tipIcon} no-drag`}
                  aria-label={t("agents.wizard.localCommandHint")}
                >
                  <Info size={13} strokeWidth={1.75} aria-hidden />
                </button>
              }
            >
              {t("agents.wizard.localCommandHint")}
            </Tooltip>
          </span>
          <input
            className={styles.mono}
            placeholder={t(
              kind === "pi" ? "agents.commandPlaceholderPi" : "agents.commandPlaceholder",
            )}
            value={command}
            autoFocus
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            onChange={(event) => onCommandChange(event.target.value)}
          />
          <span className={styles.hint}>{t("agents.commandHint")}</span>
        </label>
        <div className={styles.footer}>
          <Button variant="ghost" size="sm" type="button" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" size="sm" type="submit" disabled={missing}>
            {t("agents.wizard.next")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
