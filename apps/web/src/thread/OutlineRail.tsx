import type { AgentList, RunStatus } from "@zulv/contracts";
import {
  Brain,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  CircleStop,
  Clock,
  FileDiff,
  ShieldQuestion,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type RefObject,
} from "react";
import { useAgents } from "../agents/agents.ts";
import { useDateTimeFormat } from "../i18n/format.ts";
import { useTranslation } from "../i18n/index.ts";
import { ProviderIcon } from "../icons/ProviderIcon.tsx";
import styles from "./OutlineRail.module.css";
import { resolveOutlineResponder, type OutlineEntry } from "./outline.ts";

// 指针第一次进入目录时等这么久再出预览,之后在行间移动立即切换(照 Codex 的 delayOpen + skipDelay)
const PREVIEW_DELAY_MS = 200;
// 判断回合是否可见时,视口顶部扣掉的渐隐区
const VIEWPORT_TOP_INSET_PX = 16;
// 横线随和被指向那行的距离逐级变长,超过这个距离的保持默认长度
const CASCADE = 3;

const rowSelector = (id: string) => `[data-outline-row="${CSS.escape(id)}"]`;

/** 列表里的这一行不在可见范围时,把列表滚到刚好露出它。 */
function keepRowVisible(list: HTMLElement | null, id: string | null) {
  if (list === null || id === null) return;
  const row = list.querySelector<HTMLElement>(rowSelector(id));
  if (row === null) return;
  const top = row.offsetTop - list.offsetTop;
  if (top < list.scrollTop) list.scrollTop = top;
  else if (top + row.offsetHeight > list.scrollTop + list.clientHeight)
    list.scrollTop = top + row.offsetHeight - list.clientHeight;
}

/**
 * 当前看得见的回合(照 Codex):观察时间线里每个 `[data-outline-id]` 回合容器,
 * 第一个到最后一个和视口(扣掉顶部渐隐和底部输入区)相交的都算。长对话只挂着一段回合,
 * `revision` 变了(挂着的那段变了)就重新找一遍要观察的容器;没挂上的回合不会被点亮。
 */
function useVisibleTurns(
  scrollRef: RefObject<HTMLElement | null>,
  ids: ReadonlyArray<string>,
  revision: string,
): ReadonlySet<string> {
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set());
  const signature = ids.join("\0");
  useEffect(() => {
    const root = scrollRef.current;
    if (root === null) return;
    const ordered = signature === "" ? [] : signature.split("\0");
    const dock = parseFloat(getComputedStyle(root).getPropertyValue("--dock-height")) || 0;
    const intersecting = new Set<string>();
    const observer = new IntersectionObserver(
      (records) => {
        for (const record of records) {
          const id = (record.target as HTMLElement).dataset.outlineId;
          if (id === undefined) continue;
          if (record.isIntersecting) intersecting.add(id);
          else intersecting.delete(id);
        }
        const first = ordered.findIndex((id) => intersecting.has(id));
        if (first === -1) return;
        const last = ordered.findLastIndex((id) => intersecting.has(id));
        const next = new Set(ordered.slice(first, last + 1));
        setVisible((current) =>
          current.size === next.size && [...current].every((id) => next.has(id)) ? current : next,
        );
      },
      { root, rootMargin: `-${VIEWPORT_TOP_INSET_PX}px 0px -${Math.round(dock)}px 0px` },
    );
    for (const element of root.querySelectorAll<HTMLElement>("[data-outline-id]"))
      observer.observe(element);
    return () => observer.disconnect();
  }, [scrollRef, signature, revision]);
  return visible;
}

const STATUS_ICONS = {
  queued: Clock,
  starting: CircleDashed,
  running: CircleDashed,
  waiting: ShieldQuestion,
  completed: CircleCheck,
  failed: CircleAlert,
  interrupted: CircleStop,
  cancelled: CircleSlash,
} as const satisfies Record<RunStatus, unknown>;

/** 预览卡头部右侧:这一轮的状态。 */
function OutlineStatus({ status }: { readonly status: RunStatus }) {
  const { t } = useTranslation();
  const Icon = STATUS_ICONS[status];
  return (
    <span className={styles.previewStatus} data-outline-status={status}>
      <Icon size={12} strokeWidth={1.75} aria-hidden />
      {/* 和时间线里的提示用同一个说法 */}
      {status === "interrupted" ? t("timeline.stopped") : t(`status.run.${status}`)}
    </span>
  );
}

export function OutlinePreview({
  entry,
  position,
  total,
  agents,
}: {
  readonly entry: OutlineEntry;
  readonly position: number;
  readonly total: number;
  readonly agents: AgentList | null;
}) {
  const { t } = useTranslation();
  const { formatDateTime } = useDateTimeFormat();
  const responder =
    entry.responder === null ? null : resolveOutlineResponder(entry.responder, agents, t);
  const title =
    entry.label !== ""
      ? entry.label
      : entry.attachments > 0
        ? t("timeline.outline.attachments", { count: entry.attachments })
        : t("timeline.outline.empty");
  return (
    <>
      {(responder !== null || entry.status !== null) && (
        <div className={styles.previewHeader}>
          {responder !== null && (
            <div className={styles.previewResponder} data-outline-responder>
              <ProviderIcon agent={responder.agent} size="md" />
              <div className={styles.responderText}>
                <span className={styles.responderAgent}>
                  {responder.instanceColor !== undefined && (
                    <span
                      className={styles.responderDot}
                      style={{ "--chip-color": responder.instanceColor } as CSSProperties}
                      aria-hidden
                    />
                  )}
                  {responder.agentLabel}
                </span>
                <span className={styles.responderDetail}>
                  <span className={styles.responderModel}>{responder.modelLabel}</span>
                  {responder.levelLabel !== null && (
                    <span className={styles.responderLevel} data-outline-thinking>
                      <Brain size={11} strokeWidth={1.75} aria-hidden />
                      {responder.levelLabel}
                    </span>
                  )}
                </span>
              </div>
            </div>
          )}
          {entry.status !== null && <OutlineStatus status={entry.status} />}
        </div>
      )}
      <div className={styles.previewTitle}>{title}</div>
      {entry.reply !== "" && <div className={styles.previewReply}>{entry.reply}</div>}
      {entry.changes !== null && (
        <div className={styles.previewChanges}>
          <FileDiff size={12} strokeWidth={1.75} aria-hidden />
          {t("timeline.fileCount", { count: entry.changes.files })}
          <span className={styles.add}>+{entry.changes.additions}</span>
          <span className={styles.del}>−{entry.changes.deletions}</span>
        </div>
      )}
      <div className={styles.previewFooter}>
        <span>
          {position}/{total}
        </span>
        <time dateTime={entry.at}>{formatDateTime(entry.at)}</time>
      </div>
    </>
  );
}

interface Pointed {
  readonly id: string;
  /** 这一行的中线相对目录顶部的位置,预览卡跟着它。 */
  readonly top: number;
}

interface Scrub {
  readonly pointerId: number;
  id: string;
  moved: boolean;
}

/**
 * 对话目录(照 Codex 的 thread-user-message-navigation-rail):时间线左侧一列短横线,每条用户消息一条。
 * 悬停出预览,点击跳过去,按住上下拖动即时跳;当前看得见的回合颜色加深。
 */
export function OutlineRail({
  entries,
  scrollRef,
  onJump,
  side = "left",
  revision = "",
}: {
  readonly side?: "left" | "right";
  readonly entries: ReadonlyArray<OutlineEntry>;
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly onJump: (id: string, behavior: "smooth" | "instant") => void;
  /** 时间线挂着的那段回合变了(长对话):重新观察。 */
  readonly revision?: string;
}) {
  const { t } = useTranslation();
  const agents = useAgents();
  const listRef = useRef<HTMLDivElement>(null);
  const scrub = useRef<Scrub | null>(null);
  const inside = useRef(false);
  const openTimer = useRef<number | undefined>(undefined);
  const [pointed, setPointed] = useState<Pointed | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [overflows, setOverflows] = useState(false);
  const ids = entries.map((entry) => entry.id);
  const visible = useVisibleTurns(scrollRef, ids, revision);
  const activeId = ids.find((id) => visible.has(id)) ?? ids.at(-1) ?? null;

  const point = useCallback((id: string) => {
    const row = listRef.current?.querySelector<HTMLElement>(rowSelector(id));
    if (row == null) return;
    const top = row.offsetTop - listRef.current!.scrollTop + row.offsetHeight / 2;
    setPointed((current) => (current?.id === id && current.top === top ? current : { id, top }));
  }, []);

  const close = useCallback(() => {
    window.clearTimeout(openTimer.current);
    openTimer.current = undefined;
    setPreviewOpen(false);
    setPointed(null);
  }, []);

  const openSoon = () => {
    if (previewOpen || openTimer.current !== undefined) return;
    openTimer.current = window.setTimeout(() => {
      openTimer.current = undefined;
      setPreviewOpen(true);
    }, PREVIEW_DELAY_MS);
  };

  useEffect(() => () => window.clearTimeout(openTimer.current), []);

  // 当前项变了就让它留在目录的可见范围里(拖动时由拖动自己管)
  useLayoutEffect(() => {
    if (!scrubbing) keepRowVisible(listRef.current, activeId);
  }, [activeId, scrubbing]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const sync = () => setOverflows(list.scrollHeight > list.clientHeight + 1);
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(list);
    return () => observer.disconnect();
  }, [entries.length]);

  const rowAt = (target: EventTarget | null): string | null => {
    const row =
      target instanceof Element ? target.closest<HTMLElement>("[data-outline-row]") : null;
    return row !== null && listRef.current?.contains(row) ? (row.dataset.outlineRow ?? null) : null;
  };

  const endScrub = (event: PointerEvent<HTMLDivElement>) => {
    const current = scrub.current;
    if (current === null || current.pointerId !== event.pointerId) return;
    scrub.current = null;
    setScrubbing(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
    if (event.type === "pointerup" && !current.moved) onJump(current.id, "smooth");
    if (!inside.current) close();
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const id = rowAt(event.target);
    if (id === null) return;
    // 不让按钮拿到焦点(否则键盘焦点样式会留在被点的行上)
    event.preventDefault();
    scrub.current = { pointerId: event.pointerId, id, moved: false };
    setScrubbing(true);
    event.currentTarget.setPointerCapture(event.pointerId);
    point(id);
    window.clearTimeout(openTimer.current);
    openTimer.current = undefined;
    setPreviewOpen(true);
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const current = scrub.current;
    if (current === null) {
      const id = rowAt(event.target);
      if (id !== null) {
        point(id);
        openSoon();
      }
      return;
    }
    if (current.pointerId !== event.pointerId) return;
    if ((event.buttons & 1) === 0) return endScrub(event);
    // 指针拖出目录上下边也按最近那行算;取目录中线上的元素,横向偏了也不丢
    const rect = event.currentTarget.getBoundingClientRect();
    const y = Math.min(Math.max(event.clientY, rect.top + 1), rect.bottom - 1);
    const id = rowAt(document.elementFromPoint(rect.left + rect.width / 2, y));
    if (id === null || id === current.id) return;
    current.id = id;
    current.moved = true;
    keepRowVisible(listRef.current, id);
    point(id);
    onJump(id, "instant");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") return close();
    const index = ids.indexOf(focusId ?? "");
    const next =
      event.key === "ArrowUp"
        ? Math.max(0, index - 1)
        : event.key === "ArrowDown"
          ? Math.min(ids.length - 1, index + 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? ids.length - 1
              : null;
    if (next === null || index === -1) return;
    event.preventDefault();
    listRef.current?.querySelector<HTMLElement>(rowSelector(ids[next]!))?.focus();
  };

  const pointedIndex = pointed === null ? -1 : ids.indexOf(pointed.id);
  const pointedEntry = pointedIndex === -1 ? undefined : entries[pointedIndex];
  const tabStop = focusId ?? activeId;

  return (
    <nav
      className={`${styles.rail} no-drag`}
      data-side={side}
      aria-label={t("timeline.outline.label")}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setFocusId(null);
        if (!inside.current && scrub.current === null) close();
      }}
    >
      <div
        ref={listRef}
        className={styles.list}
        data-overflow={overflows ? "" : undefined}
        data-scrubbing={scrubbing ? "" : undefined}
        onPointerEnter={() => (inside.current = true)}
        onPointerLeave={() => {
          inside.current = false;
          if (scrub.current === null) close();
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endScrub}
        onPointerCancel={endScrub}
        onLostPointerCapture={endScrub}
        onScroll={() => pointed !== null && point(pointed.id)}
        onKeyDown={onKeyDown}
      >
        {entries.map((entry, index) => {
          const distance = pointedIndex === -1 ? -1 : Math.abs(index - pointedIndex);
          return (
            <button
              key={entry.id}
              type="button"
              className={styles.row}
              data-outline-row={entry.id}
              data-distance={distance >= 0 && distance <= CASCADE ? distance : undefined}
              aria-current={visible.has(entry.id) ? "true" : undefined}
              aria-label={t("timeline.outline.jump", { index: index + 1 })}
              tabIndex={entry.id === tabStop ? 0 : -1}
              onFocus={() => {
                setFocusId(entry.id);
                point(entry.id);
                setPreviewOpen(true);
              }}
              // 指针的点击和拖动在列表的 pointerup 里处理(拖动时指针被列表捕获,click 落不到按钮上);这里只接键盘和读屏
              onClick={(event) => event.detail === 0 && onJump(entry.id, "smooth")}
            >
              <span className={styles.marker} />
            </button>
          );
        })}
      </div>
      {previewOpen && pointed !== null && pointedEntry !== undefined && (
        <div className={styles.preview} style={{ top: pointed.top }} aria-hidden>
          <OutlinePreview
            entry={pointedEntry}
            position={pointedIndex + 1}
            total={entries.length}
            agents={agents}
          />
        </div>
      )}
    </nav>
  );
}
