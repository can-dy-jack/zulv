import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import { Fragment, type ReactNode } from "react";
import type { MenuItem } from "./Menu.tsx";
import styles from "./Menu.module.css";

interface ContextMenuProps {
  /** 右键的区域:一个能接 ref 的单个元素。 */
  readonly children: ReactNode;
  /** 每次打开时现算(选区、能不能粘贴这些打开时才知道)。 */
  readonly items: () => ReadonlyArray<MenuItem>;
  readonly disabled?: boolean;
}

/** 右键菜单,在鼠标位置弹出;外观和 `Menu` 一样。 */
export function ContextMenu({ children, items, disabled = false }: ContextMenuProps) {
  return (
    <ContextMenuPrimitive.Root modal={false}>
      <ContextMenuPrimitive.Trigger asChild disabled={disabled}>
        {children}
      </ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuContent items={items} />
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}

function ContextMenuContent({ items }: { readonly items: () => ReadonlyArray<MenuItem> }) {
  return (
    <ContextMenuPrimitive.Content className={`${styles.content} no-drag`} collisionPadding={8}>
      {items().map((item) => (
        <Fragment key={item.label}>
          {item.separatorBefore === true && (
            <ContextMenuPrimitive.Separator className={styles.separator} />
          )}
          <ContextMenuPrimitive.Item
            className={styles.item}
            title={item.hint}
            disabled={item.disabled}
            data-danger={item.danger === true || undefined}
            onSelect={item.onSelect}
          >
            {item.icon}
            {item.label}
            {item.shortcut !== undefined && <kbd className={styles.kbd}>{item.shortcut}</kbd>}
          </ContextMenuPrimitive.Item>
        </Fragment>
      ))}
    </ContextMenuPrimitive.Content>
  );
}
