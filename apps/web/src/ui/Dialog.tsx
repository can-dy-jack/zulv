import { X } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import type { ReactNode } from "react";
import { useTranslation } from "../i18n/index.ts";
import { Button } from "./Button.tsx";
import styles from "./Dialog.module.css";

interface DialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
  /**
   * `settings`:大尺寸,没有内置标题栏和内边距,内容自己排版;
   * `palette`:靠上居中的窄条,同样内容自己排版(命令面板)。标题只给读屏用;
   * `panel`:中等大小,同样没有内置标题栏和内边距(带列表和侧栏的工具面板);
   * `wide`:和默认一样带标题栏,只是更宽(多步向导)。
   */
  readonly variant?: "default" | "wide" | "panel" | "settings" | "palette";
  /** 开在另一个对话框之上(例如设置里的"添加 Provider"):遮罩和内容要盖住下面那个对话框。 */
  readonly nested?: boolean;
}

/** 配合 `settings` 对话框,自己摆放的关闭按钮。 */
export function DialogClose({ children }: { readonly children: ReactNode }) {
  return <DialogPrimitive.Close asChild>{children}</DialogPrimitive.Close>;
}

/** 模态对话框。遮罩和内容都带 no-drag:它们盖在标题栏拖拽区上,不挖掉点击会被拖拽区吃掉。 */
export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  variant = "default",
  nested = false,
}: DialogProps) {
  const { t } = useTranslation();
  const bare = variant === "settings" || variant === "palette" || variant === "panel";
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={`${styles.overlay} ${nested ? styles.nestedOverlay : ""} no-drag`}
        />
        <DialogPrimitive.Content
          className={`${styles.content} ${variant === "default" ? "" : styles[variant]} ${nested ? styles.nestedContent : ""} no-drag`}
          onOpenAutoFocus={
            variant === "settings" || variant === "panel"
              ? (event) => {
                  event.preventDefault();
                  (event.target as HTMLElement).focus();
                }
              : undefined
          }
        >
          {bare ? (
            <>
              <DialogPrimitive.Title className={styles.hidden}>{title}</DialogPrimitive.Title>
              <DialogPrimitive.Description className={styles.hidden}>
                {title}
              </DialogPrimitive.Description>
              {children}
            </>
          ) : (
            <>
              <header className={styles.header}>
                <DialogPrimitive.Title className={styles.title}>{title}</DialogPrimitive.Title>
                <DialogPrimitive.Close asChild>
                  <Button variant="ghost" icon aria-label={t("common.close")}>
                    <X size={16} strokeWidth={1.75} aria-hidden />
                  </Button>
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
            </>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
