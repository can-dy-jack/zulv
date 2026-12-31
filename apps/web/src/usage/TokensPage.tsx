import type { UsageSummaryParams } from "@zulv/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  CalendarRange,
  ChevronRight,
  ChartNoAxesCombined,
  Coins,
  ChartColumnStacked,
  Grid3x3,
  RefreshCw,
  RotateCcw,
  Table2,
  X,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useAgents } from "../agents/agents.ts";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { useTranslation } from "../i18n/index.ts";
import { ShellLayout } from "../layout/ShellLayout.tsx";
import { useProjects } from "../state/hooks.ts";
import { Alert } from "../ui/Alert.tsx";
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
import { MarkIcon, type UsageMark } from "./usageMark.tsx";
import { only, selectionParam, type Selection } from "./usageSelection.ts";
import type { Dimension } from "./usageSeries.ts";
import { useUsageSummary } from "./useUsageSummary.ts";
import { CreditRates } from "./CreditRates.tsx";
import entryStyles from "./CreditsEntry.module.css";
import { UsageSourceProvider, useUnitText, type UsageSource } from "./usageUnit.tsx";

const UsageChartTab = lazy(() => import("./UsageChartTab.tsx"));
const UsagePatterns = lazy(() => import("./UsagePatterns.tsx"));
const UsagePivot = lazy(() => import("./UsagePivot.tsx"));
const dimensions = ["agent", "model", "project"] as const;
const all = { agent: null, model: null, project: null };
const TABS = ["chart", "patterns", "table", "pivot"] as const;
type Tab = (typeof TABS)[number];
const TAB_ICONS = {
  chart: ChartColumnStacked,
  patterns: CalendarRange,
  table: Table2,
  pivot: Grid3x3,
} as const;

const narrowScreen = matchMedia("(width < 660px)");
function subscribeWidth(notify: () => void) {
  narrowScreen.addEventListener("change", notify);
  return () => narrowScreen.removeEventListener("change", notify);
}

/** 按 credits 计费的那一类(Kiro):同一套界面,数量是 credits,金额是 credits × 每 credit 价格。 */
export function CreditsPage() {
  return (
    <UsageSourceProvider source="credits">
      <TokensPage source="credits" />
    </UsageSourceProvider>
  );
}

export function TokensPage({ source = "tokens" }: { readonly source?: UsageSource }) {
  const { t } = useTranslation();
  const ut = useUnitText();
  const navigate = useNavigate();
  const { history } = useRouter();
  const credits = source === "credits";
  // credits 页的返回:从用量统计页点进来的就退回那条历史(用量统计页自己的返回才能继续往回走);
  // 直接打开的(链接、刷新)换成用量统计页,不多推一条,免得两页之间来回跳
  const backToUsage = () => {
    if (history.location.state.fromUsage === true) history.back();
    else void navigate({ to: "/tokens", replace: true });
  };
  const narrow = useSyncExternalStore(subscribeWidth, () => narrowScreen.matches);
  const agentList = useAgents();
  const projects = useProjects();
  const [anchor, setAnchor] = useState(Date.now);
  const [tab, setTab] = useState<Tab>("chart");
  const patterns = tab === "patterns";
  const defaultRangeId = patterns ? "365d" : "30d";
  const normalRange = useState<UsageRange>(() => usageRange("30d", anchor));
  const patternRange = useState<UsageRange>(() => usageRange("365d", anchor));
  const [range, setRange] = patterns ? patternRange : normalRange;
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
      ...(credits ? { source } : {}),
    };
  }, [range, anchor, tzOffsetMinutes, filters, credits, source]);
  const { data, loading, error } = useUsageSummary(params, patterns);
  const options = useMemo(() => {
    const agents = new Map(agentList?.agents.map((agent) => [agent.id, agent]));
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const marked = (value: string, label: string, mark: UsageMark) => ({
      value,
      label,
      mark,
      icon: <MarkIcon mark={mark} />,
    });
    return {
      agent: (data?.filters.agents ?? []).map((value) => {
        const agent = agents.get(value) ?? { id: value, name: value, command: [] };
        return marked(value, agent.name, { kind: "agent", agent });
      }),
      model: (data?.filters.models ?? []).map((value) => ({
        value,
        label: value || t("tokensPage.unknownModel"),
      })),
      project: (data?.filters.projects ?? []).map(({ id, name, removed }) =>
        marked(
          id,
          !id
            ? t("tokensPage.noProject")
            : name === null
              ? t("tokensPage.deletedProject")
              : removed
                ? t("tokensPage.removedProject", { name })
                : name,
          { kind: "project", project: projectById.get(id) ?? null },
        ),
      ),
    } satisfies Record<Dimension, UsageOption[]>;
  }, [agentList, data, projects, t]);
  const optionOf = useCallback(
    (dimension: Dimension, key: string): UsageOption =>
      options[dimension].find((item) => item.value === key) ?? { value: key, label: key },
    [options],
  );
  const labelOf = useCallback(
    (dimension: Dimension, key: string) => optionOf(dimension, key).label,
    [optionOf],
  );
  const markOf = useCallback(
    (dimension: Dimension, key: string) => optionOf(dimension, key).mark,
    [optionOf],
  );
  const first = data?.coverage.first ?? null;
  const switching = data !== null && "days" in data !== patterns;
  const hasData = data !== null && !switching && data.totals.turns > 0;
  const summary = data && "series" in data ? data : null;
  const uncounted = useMemo(() => {
    const agents = new Map(agentList?.agents.map((agent) => [agent.id, agent]));
    // 已经删掉的实例不知道支不支持,不列
    return (data?.uncounted ?? []).flatMap(({ agentId, credits }) => {
      const agent = agents.get(agentId);
      if (agent === undefined) return [];
      const reason = credits
        ? ("credits" as const)
        : agent.capabilities.usageReporting
          ? ("silent" as const)
          : ("unsupported" as const);
      return [
        {
          id: agentId,
          label: agent.name,
          icon: <MarkIcon mark={{ kind: "agent", agent }} />,
          reason,
        },
      ];
    });
  }, [agentList, data]);
  const openCredits = () => void navigate({ to: "/tokens/credits", state: { fromUsage: true } });
  // 点数页的入口:库里有过点数记录才出;看规律(只有日历的结果)时沿用上一次知道的
  const [creditsAvailable, setCreditsAvailable] = useState(false);
  const knownAvailable = summary?.credits?.available;
  if (knownAvailable !== undefined && knownAvailable !== creditsAvailable)
    setCreditsAvailable(knownAvailable);
  const groups = { agent: summary?.byAgent, project: summary?.byProject, model: summary?.byModel };
  const activeFilters = dimensions.flatMap((id) => {
    const selection = filters[id];
    if (selection === null) return [];
    const picked = options[id].filter((item) => selection.has(item.value));
    const value =
      picked.length === 1 ? picked[0]!.label : `${selection.size}/${options[id].length}`;
    return [{ id, label: `${t(`tokensPage.filter.${id}`)}: ${value}` }];
  });
  const clearFilters = () => {
    setFilters(all);
    refresh();
  };
  const showAll = () => {
    setFilters(all);
    changeRange(usageRange("all", Date.now(), tzOffsetMinutes));
  };

  const sidebar = (
    <UsageSidebar
      patterns={patterns}
      narrow={narrow}
      range={range}
      onRange={changeRange}
      now={anchor}
      tzOffsetMinutes={tzOffsetMinutes}
      earliest={first}
      options={options}
      uncounted={uncounted}
      onCredits={openCredits}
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
      credits={credits ? undefined : summary?.credits}
      {...(credits ? { title: t("creditsPage.title"), onBack: backToUsage } : {})}
      extra={
        credits ? (
          <CreditRates onChanged={refresh} />
        ) : creditsAvailable ? (
          <button
            type="button"
            className={entryStyles.entry}
            data-credits-entry
            onClick={openCredits}
          >
            <Coins size={16} aria-hidden />
            <span className={entryStyles.text}>
              <span className={entryStyles.label}>{t("creditsPage.entry")}</span>
              <span className={entryStyles.hint}>{t("creditsPage.entryHint")}</span>
            </span>
            <ChevronRight size={14} className={entryStyles.chevron} aria-hidden />
          </button>
        ) : undefined
      }
    />
  );
  const main = (
    <main className={styles.page}>
      <header className={styles.head}>
        <div className={styles.tabs}>
          <TabList
            value={tab}
            onChange={setTab}
            label={t("tokensPage.tabs.label")}
            tabs={TABS.map((id) => {
              const Icon = TAB_ICONS[id];
              return { value: id, label: t(`tokensPage.tabs.${id}`), icon: <Icon size={14} /> };
            })}
          />
        </div>
        {activeFilters.length > 0 && (
          <div className={styles.activeFilters}>
            {activeFilters.map(({ id, label }) => (
              <Button
                key={id}
                size="sm"
                className={styles.chip}
                aria-label={t("tokensPage.removeFilter", { filter: label })}
                title={t("tokensPage.removeFilter", { filter: label })}
                onClick={() => select(id, null)}
              >
                <span className={styles.activeFilterText}>{label}</span>
                <X size={12} aria-hidden />
              </Button>
            ))}
            {activeFilters.length > 1 && (
              <Button
                variant="ghost"
                size="xs"
                icon
                aria-label={t("tokensPage.reset")}
                title={t("tokensPage.reset")}
                onClick={clearFilters}
              >
                <RotateCcw size={12} />
              </Button>
            )}
          </div>
        )}
      </header>
      <div className={styles.body} aria-busy={loading}>
        {error !== null && hasData && (
          <Alert
            tone="danger"
            title={t("tokensPage.loadFailed")}
            description={error}
            action={
              <Button size="sm" onClick={refresh}>
                {t("common.retry")}
              </Button>
            }
          />
        )}
        {hasData ? (
          "days" in data ? (
            <Lazy>
              <UsagePatterns
                data={data}
                params={params}
                metric={metric}
                labelOf={labelOf}
                markOf={markOf}
              />
            </Lazy>
          ) : tab === "chart" ? (
            <Lazy>
              <UsageChartTab
                data={data}
                metric={metric}
                dimension={chartDimension}
                onDimension={setChartDimension}
                labelOf={labelOf}
                markOf={markOf}
              />
            </Lazy>
          ) : tab === "table" ? (
            <section className={`${styles.panel} ${styles.panelFill}`}>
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
                agentOf={(id) => optionOf("agent", id)}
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
                  markOf={markOf}
                />
              </Lazy>
            </section>
          )
        ) : (
          <div className={styles.empty} role="status">
            {loading || (switching && !error) ? (
              <>
                <RefreshCw size={26} strokeWidth={1.5} className={styles.spinning} aria-hidden />
                <span>{t("tokensPage.loading")}</span>
              </>
            ) : error !== null ? (
              <>
                <ChartNoAxesCombined size={32} strokeWidth={1.4} aria-hidden />
                <strong>{t("tokensPage.loadFailed")}</strong>
                <p className={styles.emptyDetail}>{error}</p>
                <Button onClick={refresh}>{t("common.retry")}</Button>
              </>
            ) : first === null ? (
              <>
                <EmptyIllustration />
                <strong>{ut("noData")}</strong>
                <p className={styles.emptyDetail}>{ut("empty")}</p>
              </>
            ) : (
              <>
                <EmptyIllustration />
                <strong>{t("tokensPage.noMatch")}</strong>
                <Button onClick={showAll}>{t("tokensPage.showAll")}</Button>
              </>
            )}
          </div>
        )}
      </div>
    </main>
  );
  return narrow ? (
    <div className={styles.narrow}>
      {sidebar}
      {main}
    </div>
  ) : (
    <ShellLayout sidebar={sidebar}>{main}</ShellLayout>
  );
}

function EmptyIllustration() {
  return (
    <div className={styles.illustration} aria-hidden>
      {[18, 36, 27, 52, 40, 64, 48].map((height) => (
        <i key={height} style={{ height }} />
      ))}
    </div>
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
          <div role="status" className={styles.lazyLoading}>
            <RefreshCw size={22} strokeWidth={1.6} className={styles.spinning} aria-hidden />
            <span>{t("tokensPage.loading")}</span>
          </div>
        }
      >
        {children}
      </Suspense>
    </ErrorBoundary>
  );
}
