import { MonitorSmartphone, RotateCcwSquare, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "../ui/Button.tsx";
import { Menu, type MenuItem } from "../ui/Menu.tsx";
import { browserStore } from "./browserStore.ts";
import {
  clampViewport,
  DEVICE_PRESETS,
  matchPreset,
  rotateViewport,
  type Viewport,
} from "./viewport.ts";
import styles from "./ViewportControls.module.css";

interface ViewportMenuProps {
  readonly threadId: string;
  readonly surfaceId: string;
  readonly viewport: Viewport | null;
  readonly disabled: boolean;
}

/** 工具栏上的"视口模拟"按钮:选一个设备尺寸,或回到跟随面板。 */
export function ViewportMenu({ threadId, surfaceId, viewport, disabled }: ViewportMenuProps) {
  const { t } = useTranslation();
  const current = viewport === null ? null : matchPreset(viewport);
  const items: MenuItem[] = [
    {
      label: t("browser.viewport.responsive"),
      checked: viewport === null,
      onSelect: () => browserStore.setViewport(threadId, surfaceId, null),
    },
    ...DEVICE_PRESETS.map((preset, index) => ({
      label: preset.name,
      description: `${preset.width} × ${preset.height}`,
      checked: current?.id === preset.id,
      separatorBefore: index === 0,
      onSelect: () =>
        browserStore.setViewport(threadId, surfaceId, {
          width: preset.width,
          height: preset.height,
        }),
    })),
  ];
  return (
    <Menu
      items={items}
      disabled={disabled}
      trigger={
        <Button
          variant="ghost"
          size="xs"
          icon
          aria-label={t("browser.viewport.title")}
          title={t("browser.viewport.title")}
          aria-pressed={viewport !== null}
          data-active={viewport !== null || undefined}
          className={styles.toggle}
          data-browser-viewport-menu
          disabled={disabled}
        >
          <MonitorSmartphone size={14} strokeWidth={1.75} aria-hidden />
        </Button>
      }
    />
  );
}

interface ViewportBarProps {
  readonly threadId: string;
  readonly surfaceId: string;
  readonly viewport: Viewport;
  readonly scale: number;
}

/** 工具栏下面一行:宽 × 高(可改)、旋转、显示缩放、退出。 */
export function ViewportBar({ threadId, surfaceId, viewport, scale }: ViewportBarProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ width?: string; height?: string }>({});
  const apply = (next: Viewport | null) => browserStore.setViewport(threadId, surfaceId, next);
  const commit = (event?: FormEvent) => {
    event?.preventDefault();
    // 清空了就当没改
    const next = clampViewport(
      Number(draft.width || viewport.width),
      Number(draft.height || viewport.height),
    );
    setDraft({});
    if (next !== null) apply(next);
  };
  const field = (side: "width" | "height") => (
    <input
      className={styles.input}
      value={draft[side] ?? String(viewport[side])}
      inputMode="numeric"
      spellCheck={false}
      autoComplete="off"
      aria-label={t(side === "width" ? "browser.viewport.width" : "browser.viewport.height")}
      data-browser-viewport-input={side}
      onChange={(event) => setDraft({ ...draft, [side]: event.target.value.replace(/\D/g, "") })}
      onFocus={(event) => event.target.select()}
      onBlur={() => commit()}
    />
  );
  const preset = matchPreset(viewport);
  return (
    <form className={styles.bar} onSubmit={commit} data-browser-viewport-bar>
      <span className={styles.name}>{preset?.name ?? t("browser.viewport.custom")}</span>
      {field("width")}
      <span aria-hidden>×</span>
      {field("height")}
      <Button
        variant="ghost"
        size="xs"
        icon
        aria-label={t("browser.viewport.rotate")}
        title={t("browser.viewport.rotate")}
        data-browser-viewport-rotate
        onClick={() => apply(rotateViewport(viewport))}
      >
        <RotateCcwSquare size={14} strokeWidth={1.75} aria-hidden />
      </Button>
      {scale < 1 && (
        <span
          className={styles.scale}
          title={t("browser.viewport.scaleHint", {
            width: viewport.width,
            height: viewport.height,
          })}
          data-browser-viewport-scale
        >
          {Math.round(scale * 100)}%
        </span>
      )}
      <Button
        variant="ghost"
        size="xs"
        icon
        className={styles.exit}
        aria-label={t("browser.viewport.exit")}
        title={t("browser.viewport.exit")}
        data-browser-viewport-exit
        onClick={() => apply(null)}
      >
        <X size={14} strokeWidth={1.75} aria-hidden />
      </Button>
    </form>
  );
}
