import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ReactNode } from "react";
import styles from "./Dialog.module.css";

interface DialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
}

/** 模态对话框。遮罩和内容都带 no-drag:它们盖在标题栏拖拽区上,不挖掉点击会被拖拽区吃掉。 */
export function Dialog({ open, onOpenChange, title, description, children }: DialogProps) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={`${styles.overlay} no-drag`} />
        <DialogPrimitive.Content className={`${styles.content} no-drag`}>
          <header className={styles.header}>
            <DialogPrimitive.Title className={styles.title}>{title}</DialogPrimitive.Title>
            <DialogPrimitive.Close className={styles.close} aria-label="关闭">
              <X size={16} strokeWidth={1.75} aria-hidden />
            </DialogPrimitive.Close>
          </header>
          {description !== undefined ? (
            <DialogPrimitive.Description className={styles.description}>
              {description}
            </DialogPrimitive.Description>
          ) : (
            <DialogPrimitive.Description className={styles.hidden}>
              {title}
            </DialogPrimitive.Description>
          )}
          <div className={styles.body}>{children}</div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
