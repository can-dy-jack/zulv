import { Bot, FileDiff, FileText, GitBranch, Globe, Plus, SquareTerminal, X } from "lucide-react";
import {
  Fragment,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type WheelEvent,
} from "react";
import { PanelCrash } from "../errors/CrashScreen.tsx";
import { ErrorBoundary } from "../errors/ErrorBoundary.tsx";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { ContextMenu } from "../ui/ContextMenu.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import {
  closeTargets,
  type AddableSurfaceKind,
  type RightPanelState,
  type Surface,
  type SurfaceKind,
} from "./rightPanelState.ts";
import styles from "./RightPanel.module.css";

export type TabBadge = "agent" | "agent-active";

/** 能打开的面板种类;`unavailable` 是不能用的原因(置灰并在提示里说)。 */
export interface SurfaceOption {
  readonly kind: AddableSurfaceKind;
  readonly unavailable: string | null;
}

interface RightPanelProps {
  readonly state: RightPanelState;
  readonly options: ReadonlyArray<SurfaceOption>;
  readonly titleOf: (surface: Surface) => string;
  /** 标签页自己的图标地址(浏览器的网站图标);null 或加载失败用这种面板的默认图标。 */
  readonly faviconOf?: ((surface: Surface) => string | null) | undefined;
  /** 标签页标题后面的小标记:agent 的标签页(active = 正在操作)。 */
  readonly badgeOf?: ((surface: Surface) => TabBadge | null) | undefined;
  readonly onActivate: (id: string) => void;
  /** 关掉这些标签页(终端会先问一下、再结束进程,由调用方处理)。 */
  readonly onClose: (ids: ReadonlyArray<string>) => void;
  readonly onMove: (fromId: string, toId: string) => void;
  readonly onAdd: (kind: AddableSurfaceKind) => void;
  readonly renderSurface: (surface: Surface) => ReactNode;
}

const ICONS: Record<SurfaceKind, (size: number) => ReactNode> = {
  terminal: (size) => <SquareTerminal size={size} strokeWidth={1.75} aria-hidden />,
  diff: (size) => <FileDiff size={size} strokeWidth={1.75} aria-hidden />,
  git: (size) => <GitBranch size={size} strokeWidth={1.75} aria-hidden />,
  file: (size) => <FileText size={size} strokeWidth={1.75} aria-hidden />,
  browser: (size) => <Globe size={size} strokeWidth={1.75} aria-hidden />,
};

/** 空列表和"+"菜单里每种面板的单键快捷键。 */
const KEYS: Record<AddableSurfaceKind, string> = {
  terminal: "T",
  diff: "D",
  git: "G",
  browser: "B",
};

/**
 * 右侧面板:顶上一排标签页 + "+",下面是当前标签页的内容;
 * 还没有标签页时是"打开一个面板"的列表。标签页的图标悬停时变成关闭按钮,中键也能关;
 * 右键有关闭其他 / 关闭右侧 / 全部关闭;可以拖动排序;滚轮横向滚动标签栏。
 * 只渲染当前标签页(切走的终端断开显示,进程在服务端继续跑,切回来时接回)。
 */
export function RightPanel({
  state,
  options,
  titleOf,
  faviconOf,
  badgeOf,
  onActivate,
  onClose,
  onMove,
  onAdd,
  renderSurface,
}: RightPanelProps) {
  const { t } = useTranslation();
  const active = state.surfaces.find((surface) => surface.id === state.activeId);
  const addItems: MenuItem[] = options.map((option) => ({
    label: t(`rightPanel.surface.${option.kind}`),
    icon: ICONS[option.kind](14),
    shortcut: KEYS[option.kind],
    disabled: option.unavailable !== null,
    ...(option.unavailable === null ? {} : { hint: option.unavailable }),
    onSelect: () => onAdd(option.kind),
  }));
  return (
    <section className={styles.root} data-right-panel>
      <div className={styles.bar} data-reserve-controls>
        <TabStrip
          state={state}
          titleOf={titleOf}
          faviconOf={faviconOf}
          badgeOf={badgeOf}
          onActivate={onActivate}
          onClose={onClose}
          onMove={onMove}
        />
        <Menu
          align="start"
          items={addItems}
          trigger={
            <Button
              variant="ghost"
              size="xs"
              icon
              className={styles.add}
              aria-label={t("rightPanel.add")}
              title={t("rightPanel.add")}
              data-right-panel-add
            >
              <Plus size={14} strokeWidth={1.75} aria-hidden />
            </Button>
          }
        />
      </div>
      <div className={styles.content}>
        {active === undefined ? (
          <EmptyState options={options} onAdd={onAdd} />
        ) : (
          <ErrorBoundary
            resetKeys={[active.id]}
            fallback={({ error, componentStack, reset }) => (
              <PanelCrash error={error} componentStack={componentStack} onRetry={reset} />
            )}
          >
            {renderSurface(active)}
          </ErrorBoundary>
        )}
      </div>
    </section>
  );
}

function TabStrip({
  state,
  titleOf,
  faviconOf,
  badgeOf,
  onActivate,
  onClose,
  onMove,
}: Pick<
  RightPanelProps,
  "state" | "titleOf" | "faviconOf" | "badgeOf" | "onActivate" | "onClose" | "onMove"
>) {
  const { t } = useTranslation();
  const scroller = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  // 当前标签页换了就把它滚进可见范围
  useEffect(() => {
    if (state.activeId === null) return;
    scroller.current
      ?.querySelector<HTMLElement>(`[data-surface-id="${CSS.escape(state.activeId)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [state.activeId]);
  // 竖着滚的滚轮(大多数鼠标)换成横向滚动
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    const element = scroller.current;
    if (element === null || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    element.scrollLeft += event.deltaY;
  };
  const onDragStart = (event: DragEvent, id: string) => {
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", id);
    setDragging(id);
  };
  const onDragOver = (event: DragEvent, id: string) => {
    if (dragging === null) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget(id);
  };
  const onDrop = (event: DragEvent, id: string) => {
    event.preventDefault();
    if (dragging !== null && dragging !== id) onMove(dragging, id);
    setDragging(null);
    setDropTarget(null);
  };
  const menuFor = (id: string) => (): MenuItem[] => {
    const others = closeTargets(state, id, "others");
    const right = closeTargets(state, id, "right");
    return [
      { label: t("rightPanel.close"), onSelect: () => onClose([id]) },
      {
        label: t("rightPanel.closeOthers"),
        disabled: others.length === 0,
        onSelect: () => onClose(others),
      },
      {
        label: t("rightPanel.closeRight"),
        disabled: right.length === 0,
        onSelect: () => onClose(right),
      },
      {
        label: t("rightPanel.closeAll"),
        separatorBefore: true,
        onSelect: () => onClose(closeTargets(state, id, "all")),
      },
    ];
  };
  return (
    <div
      ref={scroller}
      className={styles.tabs}
      role="tablist"
      aria-label={t("rightPanel.tabs")}
      onWheel={onWheel}
    >
      {state.surfaces.map((surface) => {
        const title = titleOf(surface);
        const selected = surface.id === state.activeId;
        return (
          <ContextMenu key={surface.id} items={menuFor(surface.id)}>
            <div
              className={`${styles.tab} no-drag`}
              role="tab"
              tabIndex={selected ? 0 : -1}
              aria-selected={selected}
              title={title}
              draggable
              data-surface-id={surface.id}
              data-kind={surface.kind}
              data-dragging={dragging === surface.id || undefined}
              data-drop-target={(dropTarget === surface.id && dragging !== surface.id) || undefined}
              onClick={() => onActivate(surface.id)}
              onAuxClick={(event: MouseEvent) => {
                if (event.button !== 1) return;
                event.preventDefault();
                onClose([surface.id]);
              }}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onActivate(surface.id);
                }
              }}
              onDragStart={(event) => onDragStart(event, surface.id)}
              onDragOver={(event) => onDragOver(event, surface.id)}
              onDragLeave={() =>
                setDropTarget((current) => (current === surface.id ? null : current))
              }
              onDrop={(event) => onDrop(event, surface.id)}
              onDragEnd={() => {
                setDragging(null);
                setDropTarget(null);
              }}
            >
              {/* 图标本身就是关闭按钮:悬停或键盘聚焦时变成 × */}
              <button
                type="button"
                className={styles.close}
                aria-label={t("rightPanel.closeTab", { title })}
                tabIndex={-1}
                onClick={(event) => {
                  event.stopPropagation();
                  onClose([surface.id]);
                }}
              >
                <span className={styles.icon}>
                  <TabIcon kind={surface.kind} favicon={faviconOf?.(surface) ?? null} />
                </span>
                <X className={styles.x} size={12} strokeWidth={2} aria-hidden />
              </button>
              <span className={styles.title}>{title}</span>
              <AgentBadge badge={badgeOf?.(surface) ?? null} />
            </div>
          </ContextMenu>
        );
      })}
    </div>
  );
}

/** agent 的标签页在标题后面带个小机器人;正在操作时用强调色(属于"正在运行")。 */
function AgentBadge({ badge }: { readonly badge: TabBadge | null }) {
  const { t } = useTranslation();
  if (badge === null) return null;
  const active = badge === "agent-active";
  return (
    <span
      className={styles.badge}
      data-active={active || undefined}
      title={active ? t("browser.agent.active") : t("browser.agent.owned")}
    >
      <Bot size={11} strokeWidth={2} aria-hidden />
    </span>
  );
}

function TabIcon({
  kind,
  favicon,
}: {
  readonly kind: SurfaceKind;
  readonly favicon: string | null;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (favicon === null || failed === favicon) return ICONS[kind](12);
  return (
    <img
      className={styles.favicon}
      src={favicon}
      alt=""
      aria-hidden
      draggable={false}
      onError={() => setFailed(favicon)}
    />
  );
}

/** 还没有标签页时的列表:单键快捷键、↑↓ 移动、回车打开。 */
function EmptyState({
  options,
  onAdd,
}: {
  readonly options: ReadonlyArray<SurfaceOption>;
  readonly onAdd: (kind: AddableSurfaceKind) => void;
}) {
  const { t } = useTranslation();
  const [highlight, setHighlight] = useState(0);
  const latest = useRef({ options, onAdd });
  latest.current = { options, onAdd };
  // 单键快捷键:在输入框里打字、有弹层开着时不算
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable], .xterm") != null) return;
      if (document.querySelector('[role="dialog"], [role="menu"]') !== null) return;
      const option = latest.current.options.find(
        (candidate) => KEYS[candidate.kind].toLowerCase() === event.key.toLowerCase(),
      );
      if (option === undefined || option.unavailable !== null) return;
      event.preventDefault();
      latest.current.onAdd(option.kind);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  const onListKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setHighlight((current) => (current + step + options.length) % options.length);
    }
  };
  return (
    <div className={styles.empty}>
      <h2 className={styles.emptyTitle}>{t("rightPanel.emptyTitle")}</h2>
      <div className={styles.emptyList} role="listbox" onKeyDown={onListKeyDown}>
        {options.map((option, index) => {
          const row = (
            <button
              type="button"
              className={styles.emptyRow}
              role="option"
              aria-selected={index === highlight}
              aria-disabled={option.unavailable !== null}
              data-highlighted={index === highlight || undefined}
              data-surface-option={option.kind}
              onMouseEnter={() => setHighlight(index)}
              onFocus={() => setHighlight(index)}
              onClick={() => option.unavailable === null && onAdd(option.kind)}
            >
              {ICONS[option.kind](16)}
              <span className={styles.emptyLabel}>{t(`rightPanel.surface.${option.kind}`)}</span>
              <kbd className={styles.kbd}>{KEYS[option.kind]}</kbd>
            </button>
          );
          return option.unavailable === null ? (
            <Fragment key={option.kind}>{row}</Fragment>
          ) : (
            <Tooltip key={option.kind} side="left" trigger={row}>
              {option.unavailable}
            </Tooltip>
          );
        })}
      </div>
    </div>
  );
}
