import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import styles from "./UncountedAgents.module.css";

export interface UncountedAgent {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  /** credits:在点数页统计;silent:支持但这段时间没上报;unsupported:还采不到。 */
  readonly reason: "credits" | "silent" | "unsupported";
}

/** Agent 列表下面的"未计入":用过却不在 token 统计里的 agent 和原因。没有就整块不出。 */
export function UncountedAgents({
  agents,
  onCredits,
}: {
  readonly agents: ReadonlyArray<UncountedAgent>;
  readonly onCredits: () => void;
}) {
  const { t } = useTranslation();
  if (agents.length === 0) return null;
  const title = t("tokensPage.uncounted.title");
  return (
    <section className={styles.uncounted} aria-label={title}>
      <strong className={styles.title}>{title}</strong>
      <ul className={styles.list}>
        {agents.map(({ id, label, icon, reason }) => {
          const hint = t(`tokensPage.uncounted.${reason}Hint`);
          const content = (
            <>
              {icon}
              <span className={styles.label}>{label}</span>
              <span className={styles.reason}>{t(`tokensPage.uncounted.${reason}`)}</span>
              {reason === "credits" && <ChevronRight size={13} aria-hidden />}
            </>
          );
          return (
            <li key={id}>
              {reason === "credits" ? (
                <button type="button" className={styles.row} title={hint} onClick={onCredits}>
                  {content}
                </button>
              ) : (
                <div className={styles.row} title={hint}>
                  {content}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <p className={styles.note}>{t("tokensPage.uncounted.note")}</p>
    </section>
  );
}
