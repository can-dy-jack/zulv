import type { ReactNode } from "react";
import styles from "./primitives.module.css";

export function SettingsSection({
  title,
  children,
}: {
  readonly title?: string;
  readonly children: ReactNode;
}) {
  return (
    <section className={styles.section}>
      {title !== undefined && <h3 className={styles.sectionTitle}>{title}</h3>}
      <div className={styles.card}>{children}</div>
    </section>
  );
}

interface SettingsRowProps {
  readonly title: string;
  readonly description?: ReactNode;
  /** 右侧的控件。 */
  readonly control?: ReactNode;
  /** 整行宽度的内容,放在标题下面(输入框、链接、列表)。 */
  readonly children?: ReactNode;
}

export function SettingsRow({ title, description, control, children }: SettingsRowProps) {
  return (
    <div className={styles.row}>
      <div className={styles.rowHead}>
        <div className={styles.rowText}>
          <div className={styles.rowTitle}>{title}</div>
          {description !== undefined && <div className={styles.rowDescription}>{description}</div>}
        </div>
        {control !== undefined && <div className={styles.control}>{control}</div>}
      </div>
      {children !== undefined && <div className={styles.rowBody}>{children}</div>}
    </div>
  );
}
