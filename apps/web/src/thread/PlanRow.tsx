import type { TurnItem } from "@zulv/contracts";
import { ListChecks } from "lucide-react";
import { memo, useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { RichText } from "../markdown/RichText.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyIcon } from "../ui/CopyIcon.tsx";
import { useCopied } from "../ui/useCopied.ts";
import styles from "./Plan.module.css";
import { useTallEnoughToFold } from "./useTallEnoughToFold.ts";

/**
 * agent 要退出计划模式时交上来的计划(带 `proposedPlan` 的工具调用):一张 Markdown 卡片,
 * 很长时先收起;是这一轮的交付物,不跟着"工作了 …"收起。
 */
export const PlanRow = memo(function PlanRow({
  item,
  onExpand,
}: {
  readonly item: TurnItem;
  readonly onExpand: () => void;
}) {
  const { t } = useTranslation();
  const plan = item.proposedPlan ?? "";
  const { ref, tallEnough } = useTallEnoughToFold<HTMLDivElement>();
  const [expanded, setExpanded] = useState(false);
  const [copied, copy] = useCopied();
  const folded = tallEnough && !expanded;
  return (
    <div className={styles.proposed} data-proposed-plan>
      <div className={styles.proposedHead}>
        <ListChecks size={15} strokeWidth={1.75} className={styles.headIcon} aria-hidden />
        <span className={styles.proposedTitle}>{t("plan.proposed")}</span>
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("common.copy")}
          title={copied ? t("common.copied") : t("common.copy")}
          onClick={() => copy(plan)}
        >
          <CopyIcon copied={copied} size={13} />
        </Button>
      </div>
      <div className={folded ? styles.folded : undefined}>
        <div ref={ref} className={`${styles.proposedBody} selectable`}>
          <RichText text={plan} />
        </div>
      </div>
      {tallEnough && (
        <div className={styles.proposedFooter}>
          <Button
            variant="ghost"
            size="xs"
            aria-expanded={expanded}
            onClick={() => {
              if (!expanded) onExpand();
              setExpanded(!expanded);
            }}
          >
            {expanded ? t("timeline.showLess") : t("timeline.showMore")}
          </Button>
        </div>
      )}
    </div>
  );
});
