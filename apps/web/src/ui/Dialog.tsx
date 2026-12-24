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
  /** 标题后面紧跟着的内容(例如一个说明链接)。 */
  readonly titleExtra?: ReactNode;
  readonly children: ReactNode;
  /**
   * `settings`:大尺寸,没有内置标题栏和内边距,内容自己排版;
   * `palette`:靠上居中的窄条,同样内容自己排版(命令面板)。标题只给读屏用;
   * `panel`:中等大小,同样没有内置标题栏和内边距(带列表和侧栏的工具面板);
   * `sheet`:同 `panel` 没有标题栏和内边距,但窄一些、高度随内容(到上限才由内容自己滚动);
   * `wide`:和默认一样带标题栏,只是更宽(多步向导);
   * `tall`:同 `wide`,再高一些,正文撑满剩下的高度、自己不滚动(里面放长列表,列表自己滚);
   * `viewer`:铺满窗口、没有底色和边框(图片画廊),内容自己排版,点遮罩外的空白处由内容自己处理关闭。
   */
  readonly variant?:
    | "default"
    | "wide"
    | "tall"
    | "panel"
    | "sheet"
    | "settings"
    | "palette"
    | "viewer";
  /** 开在另一个对话框之上(例如设置里的"添加 Provider"):遮罩和内容要盖住下面那个对话框。 */
  readonly nested?: boolean;
  /** 开在另一个 `nested` 对话框之上(两层嵌套):遮罩和内容再高一层。 */
  readonly above?: boolean;
  /** 实底:用主题的面板底色(不是毛玻璃),描边是灰色边框。 */
  readonly opaque?: boolean;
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
  titleExtra,
  children,
  variant = "default",
  nested = false,
  above = false,
  opaque = false,
}: DialogProps) {
  const { t } = useTranslation();
  const bare =
    variant === "settings" ||
    variant === "palette" ||
    variant === "panel" ||
    variant === "sheet" ||
    variant === "viewer";
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className={`${styles.overlay} ${nested ? styles.nestedOverlay : ""} ${above ? styles.aboveOverlay : ""} no-drag`}
        />
        <DialogPrimitive.Content
          className={`${styles.content} ${variant === "default" ? "" : styles[variant]} ${nested ? styles.nestedContent : ""} ${above ? styles.aboveContent : ""} ${opaque ? styles.opaque : ""} no-drag`}
          onOpenAutoFocus={
            variant === "settings" || variant === "panel" || variant === "sheet"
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
                <div className={styles.titleGroup}>
                  <DialogPrimitive.Title className={styles.title}>{title}</DialogPrimitive.Title>
                  {titleExtra}
                </div>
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
