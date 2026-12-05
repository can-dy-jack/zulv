import { Command } from "cmdk";
import { Check, Search } from "lucide-react";
import type { ReactNode } from "react";
import styles from "./PickerList.module.css";

export interface PickerItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  /** 选中的项在右侧打勾。 */
  readonly selected?: boolean;
  /** 不能选;`detail` 说明原因。 */
  readonly disabled?: boolean;
  /** 右侧的灰字说明。 */
  readonly detail?: string;
  readonly onSelect: () => void;
}

interface PickerListProps {
  readonly items: ReadonlyArray<PickerItem>;
  readonly placeholder: string;
  readonly emptyText: string;
}

/** 带搜索框的选择列表(放在 Popover 里用):搜索只过滤列表本身,↑↓ 选择,↵ 确认。 */
export function PickerList({ items, placeholder, emptyText }: PickerListProps) {
  return (
    <Command className={styles.root} loop>
      <div className={styles.inputRow}>
        <Search size={14} strokeWidth={1.75} aria-hidden />
        <Command.Input className={styles.input} placeholder={placeholder} autoFocus />
      </div>
      <Command.List className={styles.list}>
        <Command.Empty className={styles.empty}>{emptyText}</Command.Empty>
        {items.map((item) => (
          <Command.Item
            key={item.id}
            value={`${item.id} ${item.label}`}
            className={styles.item}
            data-selected-item={item.selected === true || undefined}
            disabled={item.disabled === true}
            data-disabled-item={item.disabled === true || undefined}
            onSelect={item.onSelect}
          >
            {item.icon !== undefined && <span className={styles.icon}>{item.icon}</span>}
            <span className={styles.label}>{item.label}</span>
            {item.detail !== undefined && <span className={styles.detail}>{item.detail}</span>}
            {item.selected === true && (
              <Check size={14} strokeWidth={2} className={styles.check} aria-hidden />
            )}
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  );
}
