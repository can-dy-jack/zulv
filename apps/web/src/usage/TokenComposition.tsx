import type { UsageTotals } from "@zulv/contracts";
import { Layers3 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "../i18n/index.ts";
import { cacheHitRate, formatPercent, formatTokens } from "./usageFormat.ts";
import { useTokenParts } from "./useTokenParts.ts";
import styles from "./TokenComposition.module.css";

/** Token 构成:一根横向堆叠条,每类按占比分宽度;缓存命中率放在标题右侧。 */
export function TokenComposition({ totals }: { readonly totals: UsageTotals }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const rate = cacheHitRate(totals);
  const [highlight, setHighlight] = useState<string | null>(null);
  const parts = useTokenParts().map((part) => ({
    ...part,
    value: totals[part.key],
    ratio: totals.totalTokens ? totals[part.key] / totals.totalTokens : 0,
  }));
  return (
    <section className={styles.root}>
      <div className={styles.header}>
        <h2>
          <Layers3 size={16} aria-hidden />
          {t("tokensPage.composition")}
        </h2>
        <p
          className={styles.hit}
          title={t("tokensPage.readCount", { tokens: totals.cacheRead.toLocaleString(locale) })}
        >
          <i
            aria-hidden
            style={{
              background: `conic-gradient(var(--success) ${360 * (rate ?? 0)}deg, var(--bg-active) 0)`,
            }}
          />
          <span>{t("tokensPage.cacheHit")}</span>
          <strong>{rate === null ? "—" : formatPercent(rate, locale)}</strong>
        </p>
      </div>
      <div className={styles.bar} role="img" aria-label={t("tokensPage.composition")}>
        {parts.map(({ key, name, value, ratio, color }) =>
          value > 0 ? (
            <i
              key={key}
              style={{ flexGrow: value, color }}
              data-muted={(highlight !== null && highlight !== key) || undefined}
              onMouseEnter={() => setHighlight(key)}
              onMouseLeave={() => setHighlight(null)}
              title={`${name}: ${value.toLocaleString(locale)} (${formatPercent(ratio, locale)})`}
            />
          ) : null,
        )}
      </div>
      <dl className={styles.legend}>
        {parts.map(({ key, name, value, ratio, color }) => (
          <div
            key={key}
            title={value.toLocaleString(locale)}
            data-highlight={highlight === key || undefined}
            onMouseEnter={() => setHighlight(key)}
            onMouseLeave={() => setHighlight(null)}
          >
            <dt>
              <i style={{ background: color }} />
              {name}
            </dt>
            <dd>
              {formatTokens(value, locale)}
              <span>{formatPercent(ratio, locale)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
