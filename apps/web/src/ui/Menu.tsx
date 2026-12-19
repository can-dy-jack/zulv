import { Check } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Fragment, type ReactNode } from "react";
import styles from "./Menu.module.css";
export interface MenuItem {
  readonly label: string;
  readonly hint?: string;
  readonly icon?: ReactNode;
  /** 标题下面一行弱化的说明。 */
  readonly description?: string;
  /** 当前选中的那一项:行尾画一个对勾。 */
  readonly checked?: boolean;
  /** 破坏性操作(删除):文字和图标用危险色。 */
  readonly danger?: boolean;
  /** 置灰、不能选;原因写在 `hint` 里。 */
  readonly disabled?: boolean;
  /** 在这一项上面画一条分隔线。 */
  readonly separatorBefore?: boolean;
  /** 行尾的按键提示(比如 `T`、`⌘J`)。 */
  readonly shortcut?: string;
  readonly onSelect: () => void;
}
interface MenuProps {
  /** 触发器:必须是一个能接 ref 的单个元素(通常是 button)。 */
  readonly trigger: ReactNode;
  readonly items: ReadonlyArray<MenuItem>;
  readonly align?: "start" | "end";
  readonly className?: string;
  /** 禁用:触发器点不开。不能只靠按钮自己的 disabled,Radix 的触发器有它自己的 disabled。 */
  readonly disabled?: boolean;
  /** 受控打开(比如右键别处也要打开这个菜单);不传就由触发器自己管。 */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  /**
   * 默认是模态的(菜单开着时页面其余部分点不到)。非模态时再点一下触发器能收起菜单,
   * 触发器也收得到双击(标题双击改名要用)。
   */
  readonly modal?: boolean;
  /** 菜单关闭时是否把焦点还给触发器(默认会);接管焦点时 `event.preventDefault()`。 */
  readonly onCloseAutoFocus?: (event: Event) => void;
}
export function Menu({
  trigger,
  items,
  align = "end",
  className,
  disabled = false,
  open,
  onOpenChange,
  modal = true,
  onCloseAutoFocus,
}: MenuProps) {
  return (
    <DropdownMenu.Root
      modal={modal}
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      <DropdownMenu.Trigger asChild disabled={disabled}>
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={`${styles.content} ${className ?? ""} no-drag`}
          align={align}
          sideOffset={4}
          collisionPadding={8}
          {...(onCloseAutoFocus === undefined ? {} : { onCloseAutoFocus })}
        >
          {items.map((item) => (
            <Fragment key={item.label}>
              {item.separatorBefore === true && (
                <DropdownMenu.Separator className={styles.separator} />
              )}
              <DropdownMenu.Item
                className={styles.item}
                title={item.hint}
                disabled={item.disabled}
                data-danger={item.danger === true || undefined}
                onSelect={item.onSelect}
              >
                {item.icon}
                {item.description === undefined ? (
                  item.label
                ) : (
                  <span className={styles.text}>
                    <span>{item.label}</span>
                    <span className={styles.description}>{item.description}</span>
                  </span>
                )}
                {item.checked === true && (
                  <Check size={14} strokeWidth={2} className={styles.check} aria-hidden />
                )}
                {item.shortcut !== undefined && <kbd className={styles.kbd}>{item.shortcut}</kbd>}
              </DropdownMenu.Item>
            </Fragment>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
