import type { AcpRegistryAgent, AgentList } from "@zulv/contracts";
import { ExternalLink } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./RegistryDialog.module.css";
import { RegistrySearch } from "./RegistrySearch.tsx";

/** ACP 官方对 Registry 的说明。 */
const REGISTRY_DOCS_URL = "https://agentclientprotocol.com/get-started/registry";

interface RegistryDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly list: AgentList;
  /** 已经装好、选中的 Registry agent id。 */
  readonly selectedId: string | null;
  readonly onPicked: (agent: AcpRegistryAgent) => void;
}

/** ACP Registry 搜索,开在"添加提供商"向导之上的独立对话框。 */
export function RegistryDialog({
  open,
  onOpenChange,
  list,
  selectedId,
  onPicked,
}: RegistryDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("agents.wizard.registry.title")}
      variant="tall"
      titleExtra={
        <a
          className={styles.docs}
          href={REGISTRY_DOCS_URL}
          target="_blank"
          rel="noreferrer"
          aria-label={t("agents.wizard.registry.docs")}
          title={t("agents.wizard.registry.docs")}
          data-registry-docs
        >
          <ExternalLink size={13} strokeWidth={1.75} aria-hidden />
        </a>
      }
      nested
      above
      opaque
    >
      <RegistrySearch list={list} selectedId={selectedId} onPicked={onPicked} />
    </Dialog>
  );
}
