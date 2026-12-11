import { Plus, SquareSplitHorizontal, SquareSplitVertical, Trash2 } from "lucide-react";
import { lazy, Suspense, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";
import {
  MAX_PANES_PER_TERMINAL_TAB,
  type SplitDirection,
  type Surface,
} from "./rightPanelState.ts";
import styles from "./TerminalSurface.module.css";

// xterm 体积较大,真的要显示终端时才加载
const TerminalView = lazy(() => import("./TerminalView.tsx"));

type TerminalSurfaceState = Extract<Surface, { kind: "terminal" }>;

interface TerminalSurfaceProps {
  readonly threadId: string;
  readonly surface: TerminalSurfaceState;
  readonly titleOf: (terminalId: string) => string;
  readonly onFocusPane: (terminalId: string) => void;
  readonly onSplit: (direction: SplitDirection) => void;
  readonly onNew: () => void;
  readonly onClosePane: (terminalId: string) => void;
  readonly onLabel: (terminalId: string, label: string | null) => void;
  readonly onExit: (terminalId: string) => void;
  /** 平台快捷键的显示("⌘D"),只用于提示。 */
  readonly splitShortcut: { readonly horizontal: string; readonly vertical: string } | null;
}

/**
 * 一个终端标签页的内容(照 Dispatch 的 terminal group):最多 4 格,左右并排或上下堆叠,
 * 右上角浮一排按钮(左右分屏、上下分屏、新建终端、关闭当前这格)。
 */
export function TerminalSurface({
  threadId,
  surface,
  titleOf,
  onFocusPane,
  onSplit,
  onNew,
  onClosePane,
  onLabel,
  onExit,
  splitShortcut,
}: TerminalSurfaceProps) {
  const { t } = useTranslation();
  const full = surface.terminalIds.length >= MAX_PANES_PER_TERMINAL_TAB;
  const splitLabel = (direction: SplitDirection) => {
    const label =
      direction === "horizontal" ? t("terminal.splitHorizontal") : t("terminal.splitVertical");
    if (full) return t("terminal.splitFull", { label, max: MAX_PANES_PER_TERMINAL_TAB });
    const shortcut = splitShortcut?.[direction];
    return shortcut === undefined ? label : `${label} (${shortcut})`;
  };
  return (
    <div className={styles.root}>
      <div
        className={styles.panes}
        data-split={surface.split}
        data-multi={surface.terminalIds.length > 1 || undefined}
      >
        {surface.terminalIds.map((terminalId) => (
          <Suspense
            key={terminalId}
            fallback={<div className={styles.loading}>{t("thread.loadingTerminal")}</div>}
          >
            <TerminalView
              threadId={threadId}
              terminalId={terminalId}
              title={titleOf(terminalId)}
              active={terminalId === surface.activeTerminalId}
              onFocus={() => onFocusPane(terminalId)}
              onLabel={(label) => onLabel(terminalId, label)}
              onExit={() => onExit(terminalId)}
              onSplit={(direction) => {
                onFocusPane(terminalId);
                onSplit(direction);
              }}
            />
          </Suspense>
        ))}
      </div>
      <div className={styles.toolbar} data-terminal-toolbar>
        <ToolbarButton
          label={splitLabel("horizontal")}
          disabled={full}
          onClick={() => onSplit("horizontal")}
        >
          <SquareSplitHorizontal size={14} strokeWidth={1.75} aria-hidden />
        </ToolbarButton>
        <ToolbarButton
          label={splitLabel("vertical")}
          disabled={full}
          onClick={() => onSplit("vertical")}
        >
          <SquareSplitVertical size={14} strokeWidth={1.75} aria-hidden />
        </ToolbarButton>
        <ToolbarButton label={t("terminal.new")} disabled={false} onClick={onNew}>
          <Plus size={14} strokeWidth={1.75} aria-hidden />
        </ToolbarButton>
        <ToolbarButton
          label={t("terminal.closePane", { title: titleOf(surface.activeTerminalId) })}
          disabled={false}
          onClick={() => onClosePane(surface.activeTerminalId)}
        >
          <Trash2 size={14} strokeWidth={1.75} aria-hidden />
        </ToolbarButton>
      </div>
    </div>
  );
}

function ToolbarButton({
  label,
  disabled,
  onClick,
  children,
}: {
  readonly label: string;
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip
      side="bottom"
      trigger={
        <span className={styles.slot}>
          <Button
            variant="ghost"
            size="xs"
            icon
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          >
            {children}
          </Button>
        </span>
      }
    >
      {label}
    </Tooltip>
  );
}
