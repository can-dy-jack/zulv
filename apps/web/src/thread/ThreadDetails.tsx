import type { AgentProcess, GitStatus, ThreadPort, ThreadWorktree } from "@zulv/contracts";
import {
  Bot,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  CircleX,
  Cpu,
  GitBranch,
  Globe,
  Layers,
  ListChecks,
  Minimize2,
  Radio,
  SquareTerminal,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { portLabel } from "../browser/threadPorts.ts";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { Popover } from "../ui/Popover.tsx";
import { reportFailure } from "../ui/reportFailure.ts";
import { useBranchMenuItems, type BranchActions } from "./branchMenu.tsx";
import { aheadBehindText, branchLabel, changedFiles, OPERATION_KEYS } from "./gitBadge.ts";
import {
  detailsPlacement,
  formatElapsed,
  hasDetails,
  summarySegments,
  type CurrentPlan,
  type DetailsCounts,
  type SubagentEntry,
} from "./threadSummary.ts";
import { threadViewPrefsController, useThreadViewPrefs } from "./threadViewPrefs.ts";
import type { DetailBrowser, DetailTerminal } from "./useThreadRightPanel.tsx";
import { ThreadUsage, type ThreadUsageProps } from "./ThreadUsage.tsx";
import { hasUsage } from "./usageView.ts";
import { contextLevel, contextPercent } from "../composer/contextUsage.ts";
import { Ring } from "../composer/ContextMeter.tsx";
import styles from "./ThreadDetails.module.css";

export interface ThreadDetailsProps {
  /** 对话内查找栏开着:让到它下面。 */
  readonly findOpen: boolean;
  /** Git 线程才有。 */
  readonly git:
    | ({
        readonly status: GitStatus | null;
        readonly worktree: ThreadWorktree | undefined;
      } & BranchActions)
    | null;
  readonly plan: CurrentPlan | null;
  readonly planMode: boolean;
  /** 有回合在跑:待办里进行中的那项带扫光。 */
  readonly running: boolean;
  readonly subagents: ReadonlyArray<SubagentEntry>;
  readonly onJumpToRun: (runId: string) => void;
  readonly terminals: ReadonlyArray<DetailTerminal>;
  readonly browsers: ReadonlyArray<DetailBrowser>;
  readonly services: ReadonlyArray<ThreadPort>;
  /** null:查不到(Windows)或没取到。 */
  readonly processes: ReadonlyArray<AgentProcess> | null;
  readonly onFocusSurface: (surfaceId: string, terminalId?: string) => void;
  readonly onOpenService: (url: string) => void;
  /** 只有写权限才能停。 */
  readonly onStopProcess: ((pid: number) => Promise<void>) | undefined;
  /** 上下文与用量(`ThreadUsage`)。 */
  readonly usage: ThreadUsageProps;
  /** 卡片以"挤占"方式展开(要给它让出右边的宽度)或不再展开时通知外层。 */
  readonly onPushedChange: (pushed: boolean) => void;
}

/** 父元素(时间线所在的 `.thread-body`)的宽度。 */
function useParentWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current?.parentElement;
    if (element === null || element === undefined) return;
    const sync = () => setWidth(element.getBoundingClientRect().width);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/**
 * 对话详情:时间线右上方汇总当前对话的分支、待办、子 agent 和后台任务。宽度够(`detailsPlacement`)时是
 * 卡片(可收起):浮在内容列右侧留白里,或(偏好选了挤占、留白放不下)占位让内容往左;不够宽或收起时是
 * 右上角的竖排小胶囊(少占横向空间),窄的时候点开是向左展开的浮层。
 */
export function ThreadDetails(props: ThreadDetailsProps) {
  const { t } = useTranslation();
  const prefs = useThreadViewPrefs();
  const anchorRef = useRef<HTMLDivElement>(null);
  const width = useParentWidth(anchorRef);
  const [popoverOpen, setPopoverOpen] = useState(false);
  const placement = width === null ? null : detailsPlacement(width, prefs.detailsLayout);
  const wide = placement !== null;
  useEffect(() => {
    if (wide) setPopoverOpen(false);
  }, [wide]);

  const branch =
    props.git === null ? null : branchLabel(props.git.status, props.git.worktree?.branch);
  const background =
    props.terminals.length +
    props.browsers.length +
    props.services.length +
    (props.processes?.length ?? 0);
  const counts: DetailsCounts = {
    branch,
    plan: props.plan === null ? null : { done: props.plan.done, total: props.plan.entries.length },
    subagents: props.subagents.length,
    subagentsRunning: props.subagents.filter((entry) => entry.status === "running").length,
    background,
    usage: hasUsage(props.usage.stats, props.usage.context),
    contextPercent: contextPercent(props.usage.context),
  };
  const pushed =
    prefs.details && prefs.detailsExpanded && placement === "push" && hasDetails(counts);
  const { onPushedChange } = props;
  useLayoutEffect(() => {
    onPushedChange(pushed);
    return () => onPushedChange(false);
  }, [pushed, onPushedChange]);
  // 定位层一直在(量父元素的宽度要用它),里面没东西时不接指针、看不见
  const anchor = (children: ReactNode) => (
    <div
      ref={anchorRef}
      className={styles.anchor}
      data-find-open={props.findOpen || undefined}
      data-thread-details
    >
      {children}
    </div>
  );
  if (!prefs.details || width === null || !hasDetails(counts)) return anchor(null);

  if (wide && prefs.detailsExpanded)
    return anchor(
      <aside className={styles.card} aria-label={t("thread.details.title")}>
        <div className={styles.head}>
          <span className={styles.headTitle}>{t("thread.details.title")}</span>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={t("thread.details.collapse")}
            title={t("thread.details.collapse")}
            onClick={() => threadViewPrefsController.setDetailsExpanded(false)}
          >
            <Minimize2 size={12} strokeWidth={1.75} aria-hidden />
          </Button>
        </div>
        <div className={styles.body}>
          <DetailsBody {...props} branch={branch} onDone={() => {}} />
        </div>
      </aside>,
    );

  const segments = summarySegments(counts);
  const summary = segments
    .map((segment) =>
      segment.kind === "usage"
        ? segment.percent === null
          ? t("thread.details.usage.title")
          : t("thread.details.summaryContext", { percent: segment.percent })
        : segment.kind === "branch"
          ? segment.branch
          : segment.kind === "plan"
            ? t("thread.details.summaryPlan", { done: segment.done, total: segment.total })
            : segment.kind === "subagents"
              ? t("thread.details.summarySubagents", { count: segment.count })
              : t("thread.details.summaryBackground", { count: segment.count }),
    )
    .join(" · ");
  const pill = (
    <button
      type="button"
      className={`${styles.pill} no-drag`}
      aria-label={`${t("thread.details.expand")}: ${summary}`}
      title={`${t("thread.details.expand")}\n${summary}`}
      aria-expanded={wide ? false : popoverOpen}
    >
      {segments.map((segment) => (
        <span key={segment.kind} className={styles.segment} data-kind={segment.kind}>
          {segment.kind === "usage" ? (
            <>
              <Ring percent={segment.percent} level={contextLevel(segment.percent)} size={12} />
              {segment.percent !== null && (
                <span className={styles.numeric}>{segment.percent}%</span>
              )}
            </>
          ) : segment.kind === "branch" ? (
            <GitBranch size={12} strokeWidth={1.75} aria-hidden />
          ) : segment.kind === "plan" ? (
            <>
              <ListChecks size={12} strokeWidth={1.75} aria-hidden />
              <span className={styles.numeric}>
                {segment.done}/{segment.total}
              </span>
            </>
          ) : segment.kind === "subagents" ? (
            <>
              <Bot size={12} strokeWidth={1.75} aria-hidden />
              <span className={styles.numeric}>{segment.count}</span>
            </>
          ) : (
            <>
              <Layers size={12} strokeWidth={1.75} aria-hidden />
              <span className={styles.numeric}>{segment.count}</span>
            </>
          )}
        </span>
      ))}
      <ChevronLeft size={12} strokeWidth={1.75} className={styles.pillIcon} aria-hidden />
    </button>
  );
  return anchor(
    <Popover
      open={!wide && popoverOpen}
      onOpenChange={(open) => {
        if (wide) {
          if (open) threadViewPrefsController.setDetailsExpanded(true);
        } else setPopoverOpen(open);
      }}
      trigger={pill}
      side="left"
      align="start"
      className={styles.popover ?? ""}
    >
      <div className={styles.head}>
        <span className={styles.headTitle}>{t("thread.details.title")}</span>
      </div>
      <div className={styles.body}>
        <DetailsBody {...props} branch={branch} onDone={() => setPopoverOpen(false)} />
      </div>
    </Popover>,
  );
}

function Section({
  title,
  meta,
  open,
  onToggle,
  children,
}: {
  readonly title: string;
  readonly meta?: ReactNode;
  /** 给了 `onToggle` 标题就是开合按钮;`open` 为 false 时不渲染内容。 */
  readonly open?: boolean;
  readonly onToggle?: () => void;
  readonly children: ReactNode;
}) {
  const expanded = open !== false;
  return (
    <section className={styles.section} data-open={expanded || undefined}>
      <div className={styles.sectionHead}>
        {onToggle === undefined ? (
          <span>{title}</span>
        ) : (
          <button
            type="button"
            className={styles.sectionToggle}
            aria-expanded={expanded}
            onClick={onToggle}
          >
            <ChevronRight size={12} strokeWidth={1.75} className={styles.chevron} aria-hidden />
            <span>{title}</span>
          </button>
        )}
        {meta}
      </div>
      {expanded && children}
    </section>
  );
}

function Row({
  icon,
  title,
  meta,
  sub,
  running = false,
  hint,
  onClick,
  menu,
  trailing,
}: {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly meta?: ReactNode | undefined;
  readonly sub?: ReactNode | undefined;
  readonly running?: boolean;
  readonly hint?: string | undefined;
  readonly onClick?: (() => void) | undefined;
  /** 点这一行打开的菜单(和 `onClick` 二选一)。 */
  readonly menu?: ReadonlyArray<MenuItem> | undefined;
  readonly trailing?: ReactNode | undefined;
}) {
  const content = (
    <>
      <span className={styles.rowIcon}>{icon}</span>
      <span className={styles.rowMain}>
        <span className={styles.rowLine}>
          <span className={styles.rowTitle}>{title}</span>
          {meta !== undefined && (
            <span className={styles.rowMeta} data-running={running || undefined}>
              {meta}
            </span>
          )}
        </span>
        {sub !== undefined && <span className={styles.rowSub}>{sub}</span>}
      </span>
    </>
  );
  if (menu !== undefined)
    return (
      <Menu
        align="start"
        trigger={
          <button type="button" className={styles.row} title={hint}>
            {content}
          </button>
        }
        items={menu}
      />
    );
  return onClick === undefined ? (
    <div className={styles.row} title={hint}>
      {content}
      {trailing}
    </div>
  ) : (
    <div className={styles.rowWrap}>
      <button type="button" className={styles.row} title={hint} onClick={onClick}>
        {content}
      </button>
      {trailing}
    </div>
  );
}

function PlanIcon({ status }: { readonly status: "pending" | "in_progress" | "completed" }) {
  const Icon = status === "completed" ? CircleCheck : status === "in_progress" ? CircleDot : Circle;
  return <Icon size={12} strokeWidth={1.75} className={styles.planIcon} aria-hidden />;
}

function DetailsBody({
  git,
  branch,
  plan,
  planMode,
  running,
  subagents,
  onJumpToRun,
  terminals,
  browsers,
  services,
  processes,
  onFocusSurface,
  onOpenService,
  onStopProcess,
  usage,
  onDone,
}: ThreadDetailsProps & { readonly branch: string | null; readonly onDone: () => void }) {
  const { t } = useTranslation();
  const [confirmPid, setConfirmPid] = useState<number | null>(null);
  const { planCollapsed } = useThreadViewPrefs();
  useEffect(() => {
    if (confirmPid === null) return;
    const timer = setTimeout(() => setConfirmPid(null), 3000);
    return () => clearTimeout(timer);
  }, [confirmPid]);
  const done =
    <T,>(action: () => T) =>
    () => {
      action();
      onDone();
    };
  const status = git?.status ?? null;
  const branchItems = useBranchMenuItems(
    git === null ? null : branch,
    git?.worktree,
    git ?? { onOpenBranchDiff: () => {} },
  ).map((item) => ({ ...item, onSelect: done(item.onSelect) }));
  const changes = status === null ? 0 : changedFiles(status);
  const gitSub = [
    status?.operation == null
      ? null
      : t(`thread.header.operation.${OPERATION_KEYS[status.operation]}`),
    status !== null && status.counts.conflicted > 0
      ? t("thread.details.conflicts", { count: status.counts.conflicted })
      : null,
    status === null
      ? null
      : changes > 0
        ? t("thread.details.changes", { count: changes })
        : t("thread.details.clean"),
    git?.worktree?.baseBranch === undefined
      ? null
      : t("thread.details.baseBranch", { base: git.worktree.baseBranch }),
  ].filter((part) => part !== null);
  const hasBackground =
    terminals.length + browsers.length + services.length + (processes?.length ?? 0) > 0;

  return (
    <>
      {hasUsage(usage.stats, usage.context) && (
        <section className={styles.section} data-thread-details-usage>
          <ThreadUsage {...usage} />
        </section>
      )}
      {git !== null && branch !== null && (
        <Section title={t("thread.details.branch")}>
          <Row
            icon={<GitBranch size={14} strokeWidth={1.75} aria-hidden />}
            title={branch}
            meta={status === null ? undefined : (aheadBehindText(status) ?? undefined)}
            sub={gitSub.length === 0 ? undefined : gitSub.join(" · ")}
            hint={git.worktree?.path}
            menu={branchItems}
          />
        </Section>
      )}
      {plan !== null && (
        <Section
          title={t("thread.details.plan")}
          open={!planCollapsed}
          onToggle={() => threadViewPrefsController.setPlanCollapsed(!planCollapsed)}
          meta={
            <span className={styles.sectionMeta}>
              {planMode && <span className={styles.chip}>{t("thread.details.planMode")}</span>}
              <span className={styles.numeric}>
                {plan.done}/{plan.entries.length}
              </span>
            </span>
          }
        >
          <ul className={`${styles.plan} selectable`}>
            {plan.entries.map((entry, index) => (
              <li key={index} className={styles.planEntry} data-status={entry.status}>
                <PlanIcon status={entry.status} />
                <span
                  className={`${styles.planText} ${running && entry.status === "in_progress" ? styles.shine : ""}`}
                >
                  {entry.content}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
      {subagents.length > 0 && (
        <Section title={t("thread.details.subagents")}>
          {subagents.map((entry) => {
            const Icon =
              entry.status === "running" ? Bot : entry.status === "failed" ? CircleX : CircleCheck;
            const sub = [
              entry.actions > 0
                ? t("thread.details.subagentActions", { count: entry.actions })
                : null,
              entry.current === null
                ? null
                : t("thread.details.subagentNow", { action: entry.current }),
            ].filter((part) => part !== null);
            return (
              <Row
                key={entry.id}
                icon={
                  <Icon
                    size={14}
                    strokeWidth={1.75}
                    className={styles.subagentIcon}
                    data-status={entry.status}
                    aria-label={t(`thread.details.status.${entry.status}`)}
                  />
                }
                title={
                  <span className={entry.status === "running" ? styles.shine : undefined}>
                    {entry.title}
                  </span>
                }
                sub={sub.length === 0 ? undefined : sub.join(" · ")}
                hint={`${entry.title}\n${t("thread.details.subagentJump")}`}
                onClick={done(() => onJumpToRun(entry.runId))}
              />
            );
          })}
        </Section>
      )}
      {hasBackground && (
        <Section title={t("thread.details.background")}>
          {terminals.map((terminal) => (
            <Row
              key={terminal.terminalId}
              icon={<SquareTerminal size={14} strokeWidth={1.75} aria-hidden />}
              title={terminal.running ?? terminal.name}
              meta={terminal.running === null ? t("thread.details.terminalIdle") : terminal.name}
              running={terminal.running !== null}
              onClick={done(() => onFocusSurface(terminal.surfaceId, terminal.terminalId))}
            />
          ))}
          {browsers.map((browser) => (
            <Row
              key={browser.surfaceId}
              icon={
                browser.favicon === null ? (
                  <Globe size={14} strokeWidth={1.75} aria-hidden />
                ) : (
                  <img src={browser.favicon} alt="" className={styles.favicon} />
                )
              }
              title={browser.title}
              meta={
                browser.agentActive
                  ? t("thread.details.browserAgentActive")
                  : browser.agent
                    ? t("thread.details.browserAgent")
                    : undefined
              }
              running={browser.agentActive}
              hint={browser.url === "" ? undefined : browser.url}
              onClick={done(() => onFocusSurface(browser.surfaceId))}
            />
          ))}
          {services.map((service) => (
            <Row
              key={service.port}
              icon={<Radio size={14} strokeWidth={1.75} aria-hidden />}
              title={portLabel(service)}
              meta={service.process ?? undefined}
              hint={t("thread.details.service")}
              onClick={done(() => onOpenService(service.url))}
            />
          ))}
          {(processes ?? []).map((process) => (
            <Row
              key={process.pid}
              icon={<Cpu size={14} strokeWidth={1.75} aria-hidden />}
              title={<span className={styles.command}>{process.command}</span>}
              meta={formatElapsed(process.elapsedSeconds)}
              running
              hint={`${process.command}\n${t("thread.details.process", { elapsed: formatElapsed(process.elapsedSeconds) })}`}
              trailing={
                onStopProcess === undefined ? undefined : (
                  <Button
                    variant={confirmPid === process.pid ? "danger" : "ghost"}
                    size="xs"
                    className={styles.stop}
                    data-confirm={confirmPid === process.pid || undefined}
                    title={
                      confirmPid === process.pid
                        ? t("thread.details.stopConfirm")
                        : t("thread.details.stop")
                    }
                    onClick={() => {
                      if (confirmPid !== process.pid) return setConfirmPid(process.pid);
                      setConfirmPid(null);
                      reportFailure(
                        onStopProcess(process.pid),
                        `stop-process:${process.pid}`,
                        t("toast.stopProcessFailed"),
                      );
                    }}
                  >
                    {confirmPid === process.pid
                      ? t("thread.details.stopConfirm")
                      : t("thread.details.stop")}
                  </Button>
                )
              }
            />
          ))}
        </Section>
      )}
    </>
  );
}
