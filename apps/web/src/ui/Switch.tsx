import { Switch as SwitchPrimitive } from "radix-ui";
import styles from "./Switch.module.css";

interface SwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly size?: "sm" | "md";
  readonly "aria-label": string;
  readonly title?: string;
}

/** 开关(Provider 的启用、模型是否出现在选择器里)。 */
export function Switch({ size = "md", ...props }: SwitchProps) {
  return (
    <SwitchPrimitive.Root className={`${styles.root} no-drag`} data-size={size} {...props}>
      <SwitchPrimitive.Thumb className={styles.thumb} />
    </SwitchPrimitive.Root>
  );
}
