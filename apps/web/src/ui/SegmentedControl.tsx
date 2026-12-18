import { ToggleGroup } from "radix-ui";
import { useId, type ReactNode } from "react";
import { SlidingThumb } from "./Motion.tsx";
import { Tooltip } from "./Tooltip.tsx";
import styles from "./SegmentedControl.module.css";

interface SegmentedControlProps<T extends string> {
  readonly value: T;
  readonly options: ReadonlyArray<{
    readonly value: T;
    readonly label: ReactNode;
    /** 图标选项的提示同时作为读屏名称。 */
    readonly tooltip?: string;
  }>;
  readonly onChange: (value: T) => void;
  readonly label: string;
  /** 只写布局(宽度、边距)。 */
  readonly className?: string | undefined;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: SegmentedControlProps<T>) {
  const thumbId = useId();
  return (
    <ToggleGroup.Root
      type="single"
      className={className === undefined ? styles.root : `${styles.root} ${className}`}
      value={value}
      aria-label={label}
      // Radix 允许再次点击取消选中,单选控件不需要这个行为
      onValueChange={(next) => next !== "" && onChange(next as T)}
    >
      {options.map((option) => {
        const item = (
          <ToggleGroup.Item
            key={option.value}
            value={option.value}
            className={styles.item}
            aria-label={option.tooltip}
          >
            {option.value === value && <SlidingThumb layoutId={thumbId} className={styles.thumb} />}
            <span className={styles.label}>{option.label}</span>
          </ToggleGroup.Item>
        );
        return option.tooltip ? (
          <Tooltip key={option.value} trigger={item}>
            {option.tooltip}
          </Tooltip>
        ) : (
          item
        );
      })}
    </ToggleGroup.Root>
  );
}
