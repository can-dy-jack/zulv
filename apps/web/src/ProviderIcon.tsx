import styles from "./ProviderIcon.module.css";

interface ProviderIconProps {
  readonly name: string;
  readonly size?: "sm" | "md" | "lg";
}

/** Provider 的图标:名字首字母的方块(没有品牌图标,颜色跟主题走)。 */
export function ProviderIcon({ name, size = "sm" }: ProviderIconProps) {
  const first = name.trim().codePointAt(0);
  const letter = first === undefined ? "?" : String.fromCodePoint(first).toUpperCase();
  return (
    <span className={styles.root} data-size={size} aria-hidden>
      {letter}
    </span>
  );
}
