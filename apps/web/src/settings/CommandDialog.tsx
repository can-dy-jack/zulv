import type { AgentKind } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { SegmentedControl } from "../ui/SegmentedControl.tsx";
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
        className={styles.form}
        onSubmit={(event) => {
          event.preventDefault();
          if (!missing) onConfirm();
        }}
      >
        <p className={styles.hint}>{t("agents.commandHint")}</p>
        <SegmentedControl
          label={t("agents.kind")}
          value={kind}
          options={[
            { value: "acp", label: t("agents.kindAcp") },
            { value: "pi", label: t("agents.kindPi") },
          ]}
          onChange={onKindChange}
        />
        <input
          aria-label={t("agents.command")}
          placeholder={t(
            kind === "pi" ? "agents.commandPlaceholderPi" : "agents.commandPlaceholder",
          )}
          value={command}
          autoFocus
          onChange={(event) => onCommandChange(event.target.value)}
        />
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
