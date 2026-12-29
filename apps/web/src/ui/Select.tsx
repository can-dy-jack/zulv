import { Check, ChevronDown } from "lucide-react";
import { Select as SelectPrimitive } from "radix-ui";
import styles from "./Select.module.css";

interface SelectProps {
  readonly value: string;
  readonly options: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly onChange: (value: string) => void;
  readonly label: string;
  /** 追加在触发器上的类(窄处要收窄时用)。 */
  readonly className?: string | undefined;
  readonly disabled?: boolean | undefined;
}

/** 下拉选择。弹层带 no-drag(会盖在标题栏拖拽区上),层级高于对话框。 */
export function Select({ value, options, onChange, label, className, disabled }: SelectProps) {
  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={onChange}
      {...(disabled === undefined ? {} : { disabled })}
    >
      <SelectPrimitive.Trigger
        className={className === undefined ? styles.trigger : `${styles.trigger} ${className}`}
        aria-label={label}
      >
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon className={styles.chevron}>
          <ChevronDown size={14} strokeWidth={1.75} aria-hidden />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          className={`${styles.content} no-drag`}
          position="popper"
          sideOffset={4}
          collisionPadding={8}
        >
          <SelectPrimitive.Viewport>
            {options.map((option) => (
              <SelectPrimitive.Item key={option.value} value={option.value} className={styles.item}>
                <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                <SelectPrimitive.ItemIndicator className={styles.indicator}>
                  <Check size={14} strokeWidth={2} aria-hidden />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
