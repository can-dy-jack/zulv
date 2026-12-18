import type { UsageTotals } from "@zulv/contracts";
import { useTranslation } from "../i18n/index.ts";
import { cacheHitRate, formatPercent, formatTokens } from "./usageFormat.ts";
import { useTokenParts } from "./useTokenParts.ts";
import styles from "./TokenComposition.module.css";

/** Token 构成:一根横向堆叠条,每类按占比分宽度;缓存命中率放在标题右侧。 */
export function TokenComposition({ totals }: { readonly totals: UsageTotals }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const rate = cacheHitRate(totals);
  const parts = useTokenParts().map((part) => ({
    ...part,
    value: totals[part.key],
    ratio: totals.totalTokens ? totals[part.key] / totals.totalTokens : 0,
  }));
  return (
    <section className={styles.root}>
      <div className={styles.header}>
        <h2>{t("tokensPage.composition")}</h2>
        <p className={styles.hit}>
          <span>{t("tokensPage.cacheHit")}</span>
          <strong>{rate === null ? "—" : formatPercent(rate, locale)}</strong>
          <span>
            {t("tokensPage.readCount", { tokens: formatTokens(totals.cacheRead, locale) })}
          </span>
        </p>
      </div>
      <div className={styles.bar} role="img" aria-label={t("tokensPage.composition")}>
        {parts.map(({ key, name, value, ratio, color }) =>
          value > 0 ? (
            <i
              key={key}
              style={{ flexGrow: value, background: color }}
              title={`${name}: ${value.toLocaleString(locale)} (${formatPercent(ratio, locale)})`}
            />
          ) : null,
        )}
      </div>
      <dl className={styles.legend}>
        {parts.map(({ key, name, value, ratio, color }) => (
          <div key={key} title={value.toLocaleString(locale)}>
            <dt>
              <i style={{ background: color }} />
              {name}
            </dt>
            <dd>{formatTokens(value, locale)}</dd>
            <dd>{formatPercent(ratio, locale)}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
