import type { ComponentPropsWithRef } from "react";
import styles from "./Button.module.css";

export type ButtonVariant = "primary" | "outline" | "ghost" | "danger";
export type ButtonSize = "xs" | "sm" | "md" | "lg";

interface ButtonProps extends ComponentPropsWithRef<"button"> {
  readonly variant?: ButtonVariant;
  readonly size?: ButtonSize;
  /** 方形图标按钮:宽度等于高度。 */
  readonly icon?: boolean;
  readonly round?: boolean;
}

/**
 * 所有按钮的唯一入口:外观由 variant / size 决定,调用处只用 className 做布局(位置、边距、显隐)。
 * 语义行(侧栏线程、设置导航)、色板这类形状行为不同的元素才用裸 `<button>`。
 */
export function Button({
  variant = "outline",
  size = "md",
  icon = false,
  round = false,
  type = "button",
  className,
  ...props
}: ButtonProps) {
  const classes = [
    styles.root,
    styles[variant],
    styles[size],
    icon ? styles.icon : "",
    round ? styles.round : "",
    className ?? "",
  ];
  return <button type={type} className={classes.filter(Boolean).join(" ")} {...props} />;
}
