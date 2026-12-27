import { Command } from "cmdk";
import { Search } from "lucide-react";
import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { isMacPlatform } from "../commands/shortcuts.ts";
import { Dialog } from "./Dialog.tsx";
import styles from "./CommandPalette.module.css";

export interface PaletteItem {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly keywords?: ReadonlyArray<string>;
  readonly icon?: ReactNode;
  /** 标题右侧的淡色说明(例如 "git")。 */
  readonly detail?: string;
  /** 已格式化好的快捷键文字,显示在右侧。 */
  readonly shortcut?: string;
  readonly onSelect: () => void;
  /** 次要动作:⌘↵(其他平台 Ctrl+↵)或 ⌘+点击。 */
  readonly onAltSelect?: () => void;
}

/** 页脚里的一条按键说明,`keys` 已格式化好。 */
export interface PaletteHint {
  readonly keys: string;
  readonly label: string;
}

interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly items: ReadonlyArray<PaletteItem>;
  readonly title?: string;
  readonly placeholder?: string;
  readonly emptyText?: string;
  readonly hints?: ReadonlyArray<PaletteHint>;
  /** 每次打开时高亮的项;不给就沿用上次高亮的(第一次是第一项)。 */
  readonly defaultItemId?: string;
}

const itemValue = (item: PaletteItem) => `${item.id} ${item.title}`;

export function CommandPalette({
  open,
  onOpenChange,
  items,
  title,
  placeholder,
  emptyText,
  hints,
  defaultItemId,
}: CommandPaletteProps) {
  const { t } = useTranslation();
  // 受控的高亮项:⌘↵ 要知道当前高亮的是哪一项
  const [highlighted, setHighlighted] = useState("");
  // 在渲染阶段改:列表挂载时就得是默认项,晚了 cmdk 会先选中第一项
  const [wasOpen, setWasOpen] = useState(false);
  if (wasOpen !== open) {
    setWasOpen(open);
    const preset = items.find((item) => item.id === defaultItemId);
    if (open && preset !== undefined) setHighlighted(itemValue(preset));
  }
  // 保持传入的顺序:分组按第一次出现的先后排
  const grouped = new Map<string, PaletteItem[]>();
  for (const item of items) grouped.set(item.group, [...(grouped.get(item.group) ?? []), item]);
  const groups = [...grouped];
  const mod = (event: { metaKey: boolean; ctrlKey: boolean }) =>
    isMacPlatform() ? event.metaKey : event.ctrlKey;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !mod(event)) return;
    // 阻止 cmdk 自己的 Enter(它会执行普通的 onSelect)
    event.preventDefault();
    items
      .find((item) => itemValue(item).toLowerCase() === highlighted.toLowerCase())
      ?.onAltSelect?.();
  };
  const onClickCapture = (item: PaletteItem) => (event: MouseEvent) => {
    if (item.onAltSelect === undefined || !mod(event)) return;
    event.stopPropagation();
    item.onAltSelect();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title ?? t("palette.title")}
      variant="palette"
    >
      <Command
        className={styles.root}
        loop
        value={highlighted}
        onValueChange={setHighlighted}
        onKeyDown={onKeyDown}
      >
        <div className={styles.inputRow}>
          <Search size={15} strokeWidth={1.75} aria-hidden />
          <Command.Input
            className={styles.input}
            placeholder={placeholder ?? t("palette.placeholder")}
            autoFocus
          />
        </div>
        <Command.List className={styles.list}>
          <Command.Empty className={styles.empty}>{emptyText ?? t("palette.empty")}</Command.Empty>
          {groups.map(([group, groupItems]) => (
            <Command.Group key={group} heading={group} className={styles.group}>
              {groupItems.map((item) => (
                <Command.Item
                  key={item.id}
                  value={itemValue(item)}
                  keywords={[group, ...(item.keywords ?? [])]}
                  className={styles.item}
                  onSelect={item.onSelect}
                  onClickCapture={onClickCapture(item)}
                >
                  {item.icon !== undefined && <span className={styles.icon}>{item.icon}</span>}
                  <span className={styles.title}>{item.title}</span>
                  {item.detail !== undefined && (
                    <span className={styles.detail}>{item.detail}</span>
                  )}
                  {item.shortcut !== undefined && <kbd className={styles.kbd}>{item.shortcut}</kbd>}
                </Command.Item>
              ))}
            </Command.Group>
          ))}
        </Command.List>
        {hints !== undefined && hints.length > 0 && (
          <footer className={styles.footer}>
            {hints.map((hint) => (
              <span key={hint.keys} className={styles.hint}>
                <kbd className={styles.kbd}>{hint.keys}</kbd>
                {hint.label}
              </span>
            ))}
          </footer>
        )}
      </Command>
    </Dialog>
  );
}
