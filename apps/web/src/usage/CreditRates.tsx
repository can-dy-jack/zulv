import type { CreditRate } from "@zulv/contracts";
import { Pencil, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { useAgents } from "../agents/agents.ts";
import { errorText } from "../i18n/messages.ts";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { useConnectionStatus, useScopes } from "../state/hooks.ts";
import { connection } from "../state/runtime.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./CreditRates.module.css";

/** 每 credit 价格的显示:最多 4 位小数(官方价是 $0.02),更小的(Factory 一点远不到一分钱)按有效数字。 */
const formatRate = (usd: number, locale: string) =>
  new Intl.NumberFormat(locale, {
    style: "currency",
    currency: "USD",
    ...(usd > 0 && usd < 0.0001
      ? { maximumSignificantDigits: 2 }
      : { minimumFractionDigits: 2, maximumFractionDigits: 4 }),
  }).format(usd);

/**
 * 点数页侧栏里的"每 credit 价格":每个按点数计费的 Provider 一行,写着现在用的价格、官方价、改过没有。
 * 有写权限才能改(改的是服务端上的统计口径),改完 `onChanged` 让页面重新拉数。
 */
export function CreditRates({ onChanged }: { readonly onChanged: () => void }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const canWrite = useScopes().has("write");
  const connected = useConnectionStatus() === "open";
  const agentList = useAgents();
  const [rates, setRates] = useState<ReadonlyArray<CreditRate> | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!connected) return;
    void connection.request("getCreditRates", {}).then(
      (result) => setRates(result.rates),
      () => setRates([]),
    );
  }, [connected]);

  if (rates === null || rates.length === 0) return null;

  const agentOf = (provider: string) =>
    agentList?.agents.find((agent) => agent.id === provider) ??
    agentList?.agents.find((agent) => agent.base === provider) ?? {
      id: provider,
      name: provider,
      command: [provider],
    };
  const save = async (provider: string, usd: number | null) => {
    setSaving(true);
    setError(null);
    try {
      const result = await connection.request("setCreditRate", { provider, usd });
      setRates(result.rates);
      setEditing(null);
      onChanged();
    } catch (reason) {
      setError(t("creditsPage.rates.failed", { detail: errorText(reason) }));
    } finally {
      setSaving(false);
    }
  };
  const submit = (provider: string) => {
    const value = Number(draft.trim());
    if (draft.trim() === "" || !Number.isFinite(value) || value < 0 || value > 100) {
      setError(t("creditsPage.rates.invalid"));
      return;
    }
    void save(provider, value);
  };

  return (
    <section className={styles.root} aria-label={t("creditsPage.rates.title")}>
      <div className={styles.title}>{t("creditsPage.rates.title")}</div>
      <p className={styles.hint}>{t("creditsPage.rates.hint")}</p>
      <ul className={styles.list}>
        {rates.map((rate) => {
          const agent = agentOf(rate.provider);
          const open = editing === rate.provider;
          return (
            <li key={rate.provider} className={styles.row} data-credit-rate={rate.provider}>
              <div className={styles.line}>
                <ProviderIcon agent={agent} />
                <span className={styles.name}>{agent.name}</span>
                {!open && (
                  <span className={styles.value}>
                    {rate.usd === null
                      ? t("creditsPage.rates.unset")
                      : formatRate(rate.usd, locale)}
                  </span>
                )}
                {canWrite && !open && (
                  <Button
                    variant="ghost"
                    size="xs"
                    icon
                    aria-label={t("creditsPage.rates.edit", { provider: agent.name })}
                    title={t("creditsPage.rates.edit", { provider: agent.name })}
                    onClick={() => {
                      setEditing(rate.provider);
                      setDraft(rate.usd === null ? "" : String(rate.usd));
                      setError(null);
                    }}
                  >
                    <Pencil size={12} aria-hidden />
                  </Button>
                )}
              </div>
              {open ? (
                <form
                  className={styles.form}
                  onSubmit={(event) => {
                    event.preventDefault();
                    submit(rate.provider);
                  }}
                >
                  <span className={styles.currency}>$</span>
                  <input
                    className={styles.input}
                    type="number"
                    inputMode="decimal"
                    min={0}
                    max={100}
                    step="any"
                    value={draft}
                    autoFocus
                    aria-label={t("creditsPage.rates.edit", { provider: agent.name })}
                    onChange={(event) => setDraft(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Escape") setEditing(null);
                    }}
                  />
                  <Button size="xs" variant="primary" type="submit" disabled={saving}>
                    {t("creditsPage.rates.save")}
                  </Button>
                  <Button size="xs" variant="ghost" onClick={() => setEditing(null)}>
                    {t("creditsPage.rates.cancel")}
                  </Button>
                </form>
              ) : (
                <div className={styles.meta}>
                  <span>
                    {rate.defaultUsd === null
                      ? t("creditsPage.rates.noOfficial")
                      : t("creditsPage.rates.official", {
                          price: formatRate(rate.defaultUsd, locale),
                        })}
                  </span>
                  {rate.custom && (
                    <>
                      <span className={styles.badge}>{t("creditsPage.rates.custom")}</span>
                      {canWrite && (
                        <Button
                          variant="ghost"
                          size="xs"
                          disabled={saving}
                          onClick={() => void save(rate.provider, null)}
                        >
                          <RotateCcw size={11} aria-hidden />
                          {t("creditsPage.rates.reset")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error !== null && <p className={styles.error}>{error}</p>}
    </section>
  );
}
