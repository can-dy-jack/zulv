import { Check } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import type { ReactNode } from "react";
import styles from "./Menu.module.css";

export interface MenuItem {
  readonly label: string;
  readonly hint?: string;
  readonly icon?: ReactNode;
  /** 标题下面一行弱化的说明。 */
  readonly description?: string;
  /** 当前选中的那一项:行尾画一个对勾。 */
  readonly checked?: boolean;
  readonly onSelect: () => void;
}

interface MenuProps {
  /** 触发器:必须是一个能接 ref 的单个元素(通常是 button)。 */
  readonly trigger: ReactNode;
  readonly items: ReadonlyArray<MenuItem>;
  readonly align?: "start" | "end";
  /** 禁用:触发器点不开。不能只靠按钮自己的 disabled,Radix 的触发器有它自己的 disabled。 */
  readonly disabled?: boolean;
}

export function Menu({ trigger, items, align = "end", disabled = false }: MenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild disabled={disabled}>
        {trigger}
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className={`${styles.content} no-drag`}
          align={align}
          sideOffset={4}
          collisionPadding={8}
        >
          {items.map((item) => (
            <DropdownMenu.Item
              key={item.label}
              className={styles.item}
              title={item.hint}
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
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
