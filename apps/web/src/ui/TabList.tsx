import { Tabs } from "radix-ui";
import type { ReactNode } from "react";
import styles from "./TabList.module.css";

interface TabListProps<T extends string> {
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly label: string;
  /** pill: 工具栏胶囊切换（默认）；underline: 紧贴底部分隔线的页面标签页。 */
  readonly variant?: "pill" | "underline";
  readonly tabs: ReadonlyArray<{
    readonly value: T;
    readonly label: ReactNode;
    readonly icon?: ReactNode;
  }>;
}

/** 一排标签页的切换条(只管切换,内容由页面按 `value` 自己渲染)。 */
export function TabList<T extends string>({
  value,
  onChange,
  label,
  variant = "pill",
  tabs,
}: TabListProps<T>) {
  return (
    <Tabs.Root value={value} onValueChange={(next) => onChange(next as T)}>
      <Tabs.List className={styles.list} data-variant={variant} aria-label={label}>
        {tabs.map((tab) => (
          <Tabs.Trigger key={tab.value} value={tab.value} className={styles.tab}>
            {tab.icon}
            {tab.label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
    </Tabs.Root>
  );
}
