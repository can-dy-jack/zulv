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
  /**
   * 菜单关上时焦点要不要回到打开前的位置;选的那一项要把焦点交给别处(比如就地改名的输入框)时返回 false。
   * 不传就总是回去。
   */
  readonly restoreFocus?: () => boolean;
}

/** 右键菜单,在鼠标位置弹出;外观和 `Menu` 一样。 */
export function ContextMenu({ children, items, disabled = false, restoreFocus }: ContextMenuProps) {
  return (
    <ContextMenuPrimitive.Root modal={false}>
      <ContextMenuPrimitive.Trigger asChild disabled={disabled}>
        {children}
      </ContextMenuPrimitive.Trigger>
      <ContextMenuPrimitive.Portal>
        <ContextMenuContent items={items} restoreFocus={restoreFocus} />
      </ContextMenuPrimitive.Portal>
    </ContextMenuPrimitive.Root>
  );
}

function ContextMenuContent({
  items,
  restoreFocus,
}: {
  readonly items: () => ReadonlyArray<MenuItem>;
  readonly restoreFocus: (() => boolean) | undefined;
}) {
  return (
    <ContextMenuPrimitive.Content
      className={`${styles.content} no-drag`}
      collisionPadding={8}
      onCloseAutoFocus={(event) => {
        if (restoreFocus !== undefined && !restoreFocus()) event.preventDefault();
      }}
    >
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
