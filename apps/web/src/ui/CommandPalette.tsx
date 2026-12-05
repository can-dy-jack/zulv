import { Command } from "cmdk";
import { Search } from "lucide-react";
import { useTranslation } from "../i18n/index.ts";
import { Dialog } from "./Dialog.tsx";
import styles from "./CommandPalette.module.css";

export interface PaletteItem {
  readonly id: string;
  readonly title: string;
  readonly group: string;
  readonly keywords?: ReadonlyArray<string>;
  /** 已格式化好的快捷键文字,显示在右侧。 */
  readonly shortcut?: string;
  readonly onSelect: () => void;
}

interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly items: ReadonlyArray<PaletteItem>;
}

export function CommandPalette({ open, onOpenChange, items }: CommandPaletteProps) {
  const { t } = useTranslation();
  // 保持传入的顺序:分组按第一次出现的先后排
  const grouped = new Map<string, PaletteItem[]>();
  for (const item of items) grouped.set(item.group, [...(grouped.get(item.group) ?? []), item]);
  const groups = [...grouped];
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("palette.title")} variant="palette">
      <Command className={styles.root} loop>
        <div className={styles.inputRow}>
          <Search size={15} strokeWidth={1.75} aria-hidden />
          <Command.Input
            className={styles.input}
            placeholder={t("palette.placeholder")}
            autoFocus
          />
        </div>
        <Command.List className={styles.list}>
          <Command.Empty className={styles.empty}>{t("palette.empty")}</Command.Empty>
          {groups.map(([group, groupItems]) => (
            <Command.Group key={group} heading={group} className={styles.group}>
              {groupItems.map((item) => (
                <Command.Item
                  key={item.id}
                  value={`${item.id} ${item.title}`}
                  keywords={[group, ...(item.keywords ?? [])]}
                  className={styles.item}
                  onSelect={item.onSelect}
                >
                  <span className={styles.title}>{item.title}</span>
                  {item.shortcut !== undefined && <kbd className={styles.kbd}>{item.shortcut}</kbd>}
                </Command.Item>
              ))}
            </Command.Group>
          ))}
        </Command.List>
      </Command>
    </Dialog>
  );
}
