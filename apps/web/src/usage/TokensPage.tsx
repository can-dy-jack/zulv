import type { UsageSummaryParams } from "@zulv/contracts";
import { ChartNoAxesCombined, ChartColumnStacked, Grid3x3, Table2 } from "lucide-react";
import { lazy, Suspense, useCallback, useMemo, useState, type ReactNode } from "react";
import { useAgents } from "../agents/agents.ts";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import { useTranslation } from "../i18n/index.ts";
import { ShellLayout } from "../layout/ShellLayout.tsx";
import { Button } from "../ui/Button.tsx";
import { TabList } from "../ui/TabList.tsx";
import styles from "./Page.module.css";
import type { UsageOption } from "./UsageMultiFilter.tsx";
import { DEFAULT_PIVOT, type PivotConfig } from "./pivotModel.ts";
import { UsageRankList } from "./UsageRankList.tsx";
import { UsageSidebar } from "./UsageSidebar.tsx";
import type { Metric } from "./usageFormat.ts";
import {
  isDefaultRange,
  localOffsetMinutes,
  rangeBounds,
  usageRange,
  type UsageRange,
} from "./usageRange.ts";
import { only, selectionParam, type Selection } from "./usageSelection.ts";
import type { Dimension } from "./usageSeries.ts";
import { useUsageSummary } from "./useUsageSummary.ts";

const UsageChartTab = lazy(() => import("./UsageChartTab.tsx"));
const UsagePivot = lazy(() => import("./UsagePivot.tsx"));
const dimensions = ["agent", "model", "project"] as const;
const all = { agent: null, model: null, project: null };
const defaultRangeId = "30d";
const TABS = ["chart", "table", "pivot"] as const;
type Tab = (typeof TABS)[number];
const TAB_ICONS = { chart: ChartColumnStacked, table: Table2, pivot: Grid3x3 } as const;

export function TokensPage() {
  const { t } = useTranslation();
  const agentList = useAgents();
  const [anchor, setAnchor] = useState(Date.now);
  const [range, setRange] = useState<UsageRange>(() => usageRange(defaultRangeId, anchor));
  const [tab, setTab] = useState<Tab>("chart");
  const [metric, setMetric] = useState<Metric>("tokens");
  const [chartDimension, setChartDimension] = useState<Dimension>("agent");
  const [rankDimension, setRankDimension] = useState<Dimension>("agent");
  const [pivot, setPivot] = useState<PivotConfig>(DEFAULT_PIVOT);
  const [filters, setFilters] = useState<Record<Dimension, Selection>>(all);
  const filtered =
    !isDefaultRange(range, defaultRangeId) || dimensions.some((id) => filters[id] !== null);
  const refresh = () => setAnchor(Date.now());
  const tzOffsetMinutes = localOffsetMinutes(new Date(anchor));
  const select = (id: Dimension, selection: Selection) => {
    setFilters((previous) => ({ ...previous, [id]: selection }));
    refresh();
  };
  const changeRange = (next: UsageRange) => {
    setRange(next);
    refresh();
  };
  const params = useMemo<UsageSummaryParams>(() => {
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
  }, [range, anchor, tzOffsetMinutes, filters]);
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
  const optionOf = useCallback(
    (dimension: Dimension, key: string): UsageOption =>
      options[dimension].find((item) => item.value === key) ?? { value: key, label: key },
    [options],
  );
  const labelOf = useCallback(
    (dimension: Dimension, key: string) => optionOf(dimension, key).label,
    [optionOf],
  );
  const first = data?.coverage.first;
  const hasData = data !== null && data.totals.turns > 0;
  const groups = { agent: data?.byAgent, project: data?.byProject, model: data?.byModel };
  const showAll = () => {
    setFilters(all);
    changeRange(usageRange("all", Date.now(), tzOffsetMinutes));
  };

  return (
    <ShellLayout
      sidebar={
        <UsageSidebar
          range={range}
          onRange={changeRange}
          now={anchor}
          tzOffsetMinutes={tzOffsetMinutes}
          options={options}
          filters={filters}
          onSelect={select}
          filtered={filtered}
          onReset={() => {
            setFilters(all);
            changeRange(usageRange(defaultRangeId, Date.now(), tzOffsetMinutes));
          }}
          loading={loading}
          onRefresh={refresh}
          totals={hasData ? data.totals : null}
          metric={metric}
          onMetric={setMetric}
        />
      }
    >
      <main className={styles.page}>
        <header className={styles.head}>
          <TabList
            value={tab}
            onChange={setTab}
            label={t("tokensPage.tabs.label")}
            tabs={TABS.map((id) => {
              const Icon = TAB_ICONS[id];
              return { value: id, label: t(`tokensPage.tabs.${id}`), icon: <Icon size={14} /> };
            })}
          />
        </header>
        <div className={styles.body} aria-busy={loading}>
          {error !== null && (
            <div role="alert" className={styles.error}>
              {error}
            </div>
          )}
          {hasData ? (
            tab === "chart" ? (
              <Lazy>
                <UsageChartTab
                  data={data}
                  metric={metric}
                  dimension={chartDimension}
                  onDimension={setChartDimension}
                  labelOf={labelOf}
                />
              </Lazy>
            ) : tab === "table" ? (
              <section className={styles.panel} style={{ flex: "none" }}>
                <UsageRankList
                  key={`${rankDimension}-${anchor}`}
                  dimension={rankDimension}
                  tabs={dimensions.map((id) => ({
                    value: id,
                    label: t(`tokensPage.filter.${id}`),
                    count: groups[id]?.length ?? 0,
                  }))}
                  onDimension={setRankDimension}
                  options={options[rankDimension]}
                  groups={groups[rankDimension] ?? []}
                  totals={data.totals}
                  metric={metric}
                  onPick={(key) =>
                    select(
                      rankDimension,
                      only(
                        options[rankDimension].map((item) => item.value),
                        key,
                      ),
                    )
                  }
                />
              </section>
            ) : (
              <section className={`${styles.panel} ${styles.panelFill}`}>
                <Lazy>
                  <UsagePivot
                    series={data.series}
                    metric={metric}
                    config={pivot}
                    onConfig={setPivot}
                    labelOf={labelOf}
                  />
                </Lazy>
              </section>
            )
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
                  <Button onClick={showAll}>{t("tokensPage.showAll")}</Button>
                </>
              )}
            </div>
          )}
        </div>
      </main>
    </ShellLayout>
  );
}

/** 懒加载的页面块:加载中显示占位,加载或渲染失败只影响这一块。 */
function Lazy({ children }: { readonly children: ReactNode }) {
  const { t } = useTranslation();
  return (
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
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}
