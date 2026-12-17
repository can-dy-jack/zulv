import type { UsageSummaryParams, UsageTotals } from "@zulv/contracts";
import { ChartNoAxesCombined, Coins, DatabaseZap, Layers, MessagesSquare } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { useAgents } from "../agents/agents.ts";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./Page.module.css";
import overview from "./TokensPage.module.css";
import type { UsageOption } from "./UsageMultiFilter.tsx";
import { UsageRankList } from "./UsageRankList.tsx";
import { UsageSidebar, type Dimension } from "./UsageSidebar.tsx";
import { cacheHitRate, costText, formatPercent, formatTokens, type Metric } from "./usageFormat.ts";
import { localOffsetMinutes, rangeBounds, type UsageRange } from "./usageRange.ts";
import { only, selectionParam, type Selection } from "./usageSelection.ts";
import { useUsageSummary } from "./useUsageSummary.ts";

const UsageCharts = lazy(() => import("./UsageCharts.tsx"));
const dimensions = ["agent", "model", "project"] as const;
const all = { agent: null, model: null, project: null };
const defaultRange: UsageRange = "30d";

export function TokensPage() {
  const { t } = useTranslation();
  const { formatDate } = useDateTimeFormat();
  const agentList = useAgents();
  const [range, setRange] = useState<UsageRange>(defaultRange);
  const [anchor, setAnchor] = useState(Date.now);
  const [metric, setMetric] = useState<Metric>("tokens");
  const [dimension, setDimension] = useState<Dimension>("agent");
  const [filters, setFilters] = useState<Record<Dimension, Selection>>(all);
  const filtered = range !== defaultRange || dimensions.some((id) => filters[id] !== null);
  const refresh = () => setAnchor(Date.now());
  const select = (id: Dimension, selection: Selection) => {
    setFilters((previous) => ({ ...previous, [id]: selection }));
    refresh();
  };
  const params = useMemo<UsageSummaryParams>(() => {
    const tzOffsetMinutes = localOffsetMinutes(new Date(anchor));
    const agentIds = selectionParam(filters.agent);
    const projectIds = selectionParam(filters.project);
    const modelIds = selectionParam(filters.model);
    return {
      ...rangeBounds(range, anchor, tzOffsetMinutes),
      tzOffsetMinutes,
      ...(agentIds === undefined ? {} : { agentIds }),
      ...(projectIds === undefined ? {} : { projectIds }),
      ...(modelIds === undefined ? {} : { modelIds }),
    };
  }, [range, anchor, filters]);
  const { data, loading, error } = useUsageSummary(params);
  const options = useMemo(() => {
    const agents = new Map(agentList?.agents.map((agent) => [agent.id, agent]));
    return {
      agent: (data?.filters.agents ?? []).map((value) => {
        const agent = agents.get(value) ?? { id: value, name: value, command: [] };
        return { value, label: agent.name, icon: <ProviderIcon agent={agent} /> };
      }),
      model: (data?.filters.models ?? []).map((value) => ({
        value,
        label: value || t("tokensPage.unknownModel"),
      })),
      project: (data?.filters.projects ?? []).map(({ id, name, removed }) => ({
        value: id,
        label: !id
          ? t("tokensPage.noProject")
          : name === null
            ? t("tokensPage.deletedProject")
            : removed
              ? t("tokensPage.removedProject", { name })
              : name,
      })),
    } satisfies Record<Dimension, UsageOption[]>;
  }, [agentList, data, t]);
  const first = data?.coverage.first;
  const hasData = data !== null && data.totals.turns > 0;
  const groups = { agent: data?.byAgent, project: data?.byProject, model: data?.byModel };

  return (
    <div className={styles.layout}>
      <UsageSidebar
        range={range}
        onRange={(next) => {
          setRange(next);
          refresh();
        }}
        options={options}
        filters={filters}
        onSelect={select}
        filtered={filtered}
        onReset={() => {
          setFilters(all);
          setRange(defaultRange);
          refresh();
        }}
        loading={loading}
        onRefresh={refresh}
      />
      <main className={styles.page}>
        <div className={styles.content}>
          {error !== null && (
            <div role="alert" className={styles.error}>
              {error}
            </div>
          )}
          <section className={styles.panel} aria-busy={loading}>
            <Overview totals={hasData ? data.totals : null} />
            {hasData ? (
              <ErrorBoundary
                fallback={({ error, componentStack, reset }) => (
                  <PanelCrash error={error} componentStack={componentStack} onRetry={reset} />
                )}
              >
                <Suspense
                  fallback={
                    <div role="status" className={styles.empty}>
                      {t("tokensPage.loading")}
                    </div>
                  }
                >
                  <UsageCharts
                    data={data}
                    metric={metric}
                    onChange={setMetric}
                    allTime={range === "all"}
                  />
                </Suspense>
              </ErrorBoundary>
            ) : (
              <div className={styles.empty} role="status">
                <ChartNoAxesCombined size={32} strokeWidth={1.4} />
                {loading ? (
                  t("tokensPage.loading")
                ) : error !== null ? (
                  <Button onClick={refresh}>{t("tokensPage.refresh")}</Button>
                ) : first == null ? (
                  <>
                    <strong>{t("tokensPage.noData")}</strong>
                    {t("tokensPage.empty")}
                  </>
                ) : (
                  <>
                    <strong>{t("tokensPage.noMatch")}</strong>
                    <Button
                      onClick={() => {
                        setFilters(all);
                        setRange("all");
                        refresh();
                      }}
                    >
                      {t("tokensPage.showAll")}
                    </Button>
                  </>
                )}
              </div>
            )}
          </section>
          {hasData && (
            <section className={styles.panel}>
              <UsageRankList
                key={`${dimension}-${anchor}`}
                dimension={dimension}
                tabs={dimensions.map((id) => ({
                  value: id,
                  label: t(`tokensPage.filter.${id}`),
                  count: groups[id]?.length ?? 0,
                }))}
                onDimension={setDimension}
                options={options[dimension]}
                groups={groups[dimension] ?? []}
                totals={data.totals}
                metric={metric}
                onPick={(key) =>
                  select(
                    dimension,
                    only(
                      options[dimension].map((item) => item.value),
                      key,
                    ),
                  )
                }
              />
            </section>
          )}
          {first != null && <footer>{t("tokensPage.scope", { since: formatDate(first) })}</footer>}
        </div>
      </main>
    </div>
  );
}

function Overview({ totals }: { readonly totals: UsageTotals | null }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const rate = totals && cacheHitRate(totals);
  const cards = [
    {
      icon: Layers,
      label: t("tokensPage.total"),
      value: totals && formatTokens(totals.totalTokens, locale),
      hint:
        totals &&
        t("tokensPage.perTurn", {
          tokens: formatTokens(totals.totalTokens / totals.turns, locale),
        }),
    },
    {
      icon: Coins,
      label: t("tokensPage.cost"),
      value: totals && costText(totals, locale),
      hint:
        totals &&
        (totals.unpricedTokens > 0
          ? t("tokensPage.unpricedHint", { tokens: formatTokens(totals.unpricedTokens, locale) })
          : t("tokensPage.estimatedHint")),
    },
    {
      icon: MessagesSquare,
      label: t("tokensPage.turns"),
      value: totals?.turns.toLocaleString(locale),
      hint:
        totals && t("tokensPage.reasoningLine", { tokens: formatTokens(totals.reasoning, locale) }),
    },
    {
      icon: DatabaseZap,
      label: t("tokensPage.cacheHit"),
      value: rate === null ? null : formatPercent(rate, locale),
      hint: totals && t("tokensPage.readCount", { tokens: formatTokens(totals.cacheRead, locale) }),
    },
  ];
  return (
    <dl className={overview.metrics}>
      {cards.map(({ icon: Icon, label, value, hint }) => (
        <div key={label}>
          <dt>
            <Icon size={15} strokeWidth={1.7} />
            {label}
          </dt>
          <dd>{value ?? "—"}</dd>
          {hint && <dd className={overview.hint}>{hint}</dd>}
        </div>
      ))}
    </dl>
  );
}
