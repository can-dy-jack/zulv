import { useNavigate } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./Page.module.css";
import shell from "./TokensPage.module.css";

const NAV = ["overview", "byAgent", "byModel", "byProject"] as const;

/** Token 用量与费用统计。数据获取和展示方式后续再做,目前只有布局。 */
export function TokensPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [section, setSection] = useState<(typeof NAV)[number]>("overview");
  const stats = ["total", "input", "output", "cost"] as const;
  return (
    <div className={shell.root}>
      <nav className={shell.nav} aria-label={t("tokensPage.navLabel")}>
        <Button
          variant="ghost"
          size="sm"
          className={shell.back}
          onClick={() => void navigate({ to: "/" })}
        >
          <ArrowLeft size={14} strokeWidth={1.75} aria-hidden />
          {t("tokensPage.back")}
        </Button>
        <div className={shell.navList}>
          {NAV.map((id) => (
            <button
              key={id}
              type="button"
              className={shell.navItem}
              aria-current={id === section ? "page" : undefined}
              onClick={() => setSection(id)}
            >
              {t(`tokensPage.nav.${id}`)}
            </button>
          ))}
        </div>
      </nav>
      <main className={shell.main}>
        <div className={styles.root}>
          <div className={styles.content}>
            <header className={styles.header}>
              <h1 className={styles.title}>{t("tokensPage.title")}</h1>
              <p className={styles.subtitle}>{t("tokensPage.subtitle")}</p>
            </header>
            <div className={styles.cards}>
              {stats.map((key) => (
                <div key={key} className={styles.card}>
                  <span className={styles.label}>{t(`tokensPage.${key}`)}</span>
                  <span className={styles.value}>—</span>
                </div>
              ))}
            </div>
            <section className={styles.section}>
              <h2 className={styles.sectionTitle}>{t("tokensPage.trend")}</h2>
              <div className={styles.placeholder}>{t("tokensPage.trendHint")}</div>
            </section>
            <section className={styles.section}>
              <h2 className={styles.sectionTitle}>{t("tokensPage.breakdown")}</h2>
              <div className={styles.placeholder}>{t("tokensPage.breakdownHint")}</div>
            </section>
          </div>
        </div>
      </main>
    </div>
  );
}
