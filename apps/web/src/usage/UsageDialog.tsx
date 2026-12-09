import { X } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog, DialogClose } from "../ui/Dialog.tsx";
import styles from "./UsageDialog.module.css";

interface UsageDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

/** 各 agent 的余额/额度。数据获取和展示方式后续再做,目前只有布局。 */
export function UsageDialog({ open, onOpenChange }: UsageDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("usagePage.title")} variant="settings">
      <div className={styles.root}>
        <header className={styles.header}>
          <h2 className={styles.title}>{t("usagePage.title")}</h2>
          <DialogClose>
            <Button variant="ghost" icon aria-label={t("common.close")}>
              <X size={16} strokeWidth={1.75} aria-hidden />
            </Button>
          </DialogClose>
        </header>
        <div className={styles.body}>
          <p className={styles.subtitle}>{t("usagePage.subtitle")}</p>
          <div className={styles.placeholder}>{t("usagePage.balancesHint")}</div>
        </div>
      </div>
    </Dialog>
  );
}
